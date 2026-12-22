// The production diagram request on models cheaper than GPT-6 Luna, and on Luna
// with a cheaper request. Graphs land in diagram-savant/out/runs/<arm>, where
// its score.ts and audit.ts read them.
// bun --conditions=react-server experiments/diagram-cheaper/run.ts <samples> <repo,repo|all> <arm,arm>
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import OpenAI from "openai";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  architectureOutputSchema,
  expandArchitectureGraph,
} from "~/server/generate/architecture-output";
import {
  buildFileTreeLookup,
  isRepairableWithoutRetry,
  normalizeKnownGraphPaths,
  stripUnknownGraphPaths,
  validateDiagramGraph,
} from "~/server/generate/graph";
import { applyEdgeEvidence } from "~/server/generate/edge-evidence";
import { wellFormedText } from "~/server/generate/openai";
import { SYSTEM_ARCHITECTURE_PROMPT } from "~/server/generate/prompts";
import { diagramGrammar } from "../diagram-local/grammar";

type Arm = {
  model: string;
  openai?: boolean;
  effort?: "none" | "low" | "medium";
  compactTree?: boolean;
  nudge?: boolean;
  tell?: boolean;
};
const ARMS: Record<string, Arm> = {
  "luna-tree": {
    model: "gpt-6-luna",
    openai: true,
    effort: "low",
    compactTree: true,
  },
  "luna-none": { model: "gpt-6-luna", openai: true, effort: "none" },
};
/** Production's reminder for Sarvam (src/server/generate/sarvam.ts). */
const BRIEF =
  "\n\nThink briefly: settle the components and arrows in a few short lines, then write the answer. Do not draft the JSON while thinking.";
const [samples = "1", filter = "all", armList = ""] = process.argv.slice(2);
const NUDGE =
  "\n\nCover the whole repository. Before you answer, list every main folder and source file in the index and give each distinct responsibility its own node. A repository with more than about 30 source files needs 18 to 28 nodes, a smaller one 8 to 18. A diagram with too few nodes is a failed answer. Copy every path exactly from file_tree.";
const FORMAT = zodResponseFormat(
  architectureOutputSchema,
  "repository_architecture",
);
/** Google refuses the schema's length limits ("too many states"). The parser below still enforces them. */
const LOOSE_FORMAT = JSON.parse(
  JSON.stringify(FORMAT, (key, value) =>
    /^(min|max)(Length|Items)$|^pattern$/.test(key) ? undefined : value,
  ),
);
/** Without the id pattern Google's models write "p-limit" where the schema wants "p_limit". */
function plainIds(answer: any) {
  const id = (value: unknown) =>
    typeof value === "string"
      ? value
          .toLowerCase()
          .replace(/[^a-z0-9_]+/g, "_")
          .replace(/^(?=[^a-z])/, "n")
      : value;
  const { groups = [], nodes = [], edges = [] } = answer.graph ?? {};
  for (const group of groups) group.id = id(group.id);
  for (const node of nodes) {
    node.id = id(node.id);
    node.groupId = id(node.groupId);
  }
  for (const edge of edges) {
    edge.from = id(edge.from);
    edge.to = id(edge.to);
  }
  return answer;
}
/** Local engines indent their JSON, which is a quarter of the tokens. */
const MINIFIED =
  "\n\nWrite the JSON minified: one line, no indentation, no spaces or line breaks between keys, values and brackets.";
const TELL = `\n\nReply with one JSON object and nothing else, no Markdown. It must match this JSON Schema:\n${JSON.stringify(FORMAT.json_schema.schema)}`;

function compactTree(tree: string): string {
  const paths = tree.split("\n");
  const folders = new Map<string, string[]>();
  const parents = new Set(
    paths
      .filter((p) => p.includes("/"))
      .map((p) => p.slice(0, p.lastIndexOf("/"))),
  );
  for (const path of paths) {
    if (parents.has(path)) continue;
    const cut = path.lastIndexOf("/");
    const folder = cut < 0 ? "" : path.slice(0, cut);
    folders.set(folder, [...(folders.get(folder) ?? []), path.slice(cut + 1)]);
  }
  return [
    "Grouped by folder: each line is a folder's path, then its entries. A full path is the folder path followed by the entry.",
    ...[...folders].map(
      ([f, names]) => `${f ? `${f}/` : "(root)"} : ${names.join(" ")}`,
    ),
  ].join("\n");
}

const env = await Bun.file(
  `${process.env.HOME}/.config/gitdiagram/cloudflare/production.env.json`,
).json();
const openai = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
  maxRetries: 0,
  timeout: 90_000,
});
const router = new OpenAI({
  apiKey: (
    await Bun.file(
      `${process.env.HOME}/.config/gitdiagram/openrouter-api-key`,
    ).text()
  ).trim(),
  baseURL: "https://openrouter.ai/api/v1",
  maxRetries: 0,
  timeout: 90_000,
});
// VIA=google sends the same request straight to Google (GEMINI_API_KEY, an
// unbilled project runs free). Cost is worked out from Google's list prices.
const google = process.env.VIA === "google";
// VIA=local talks to llama.cpp on LOCAL_URL (an ssh tunnel to the gaming PC).
const local = process.env.VIA === "local";
// VIA=sarvam uses the YC credit at Sarvam (SARVAM_API_KEY). Cost is in rupees.
const sarvam = process.env.VIA === "sarvam";
const SARVAM_INR: Record<string, [number, number]> = {
  "glm5.3-flash": [13.5, 45],
  "deepseekv4.1-flash-1214": [14, 55],
  "deepseekv4.1-flash-1017": [14, 55],
  "deepseekv4.1-flash-1017-interactive": [25, 105],
  gemma4: [35, 90],
  "sarvam-105b": [10, 25],
  "sarvam-105b-conversations": [10, 25],
  "qwen38-27b": [18, 230],
  "glm5.3": [126, 390],
};
const client = sarvam
  ? new OpenAI({
      apiKey: process.env.SARVAM_API_KEY,
      baseURL: "https://api.sarvam.ai/v2",
      defaultHeaders: {
        "api-subscription-key": process.env.SARVAM_API_KEY ?? "",
      },
      maxRetries: 0,
      timeout: 90_000,
    })
  : google
    ? new OpenAI({
        apiKey: process.env.GEMINI_API_KEY,
        baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
        maxRetries: 0,
        timeout: 60_000,
      })
    : local
      ? new OpenAI({
          apiKey: "none",
          baseURL: process.env.LOCAL_URL ?? "http://127.0.0.1:8899/v1",
          maxRetries: 0,
          timeout: 120_000,
        })
      : router;
const GOOGLE_USD: Record<string, [number, number]> = {
  "gemini-helium": [1.5, 7.5],
  "gemini-3.5-flash-lite": [0.3, 2.5],
  "gemini-3.1-flash-lite": [0.25, 1.5],
};
/** Thinking is billed as output but left out of completion_tokens. */
function googleUsd(model: string, u: OpenAI.CompletionUsage) {
  const [input, output] = GOOGLE_USD[model]!;
  return (
    (u.prompt_tokens * input + (u.total_tokens - u.prompt_tokens) * output) /
    1e6
  );
}
/** Google's free tier is often busy: wait and ask again, timing only the call that worked. */
async function patiently<T>(call: () => Promise<T>, row: any): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    row.attempts = attempt;
    row.sentAt = performance.now();
    try {
      return await call();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (!google || attempt === 8 || (status !== 429 && status !== 503))
        throw error;
      await Bun.sleep(3_000 + 2_000 * Math.random());
    }
  }
}
const CAP_USD = Number(process.env.CAP_USD ?? 0.15);
const runs = join(import.meta.dir, "../diagram-savant/out/runs");
const repos = (await readdir(join(runs, "luna"))).filter(
  (name) =>
    name.endsWith("__1") &&
    (filter === "all" || filter.split(",").some((f) => name.includes(f))),
);
const claude = new Anthropic({
  baseURL: "https://api.anthropic.com",
  apiKey: process.env.CLAUDE_KEY ?? "none",
  maxRetries: 1,
  timeout: 90_000,
});
let spent = 0;

async function once(label: string, repo: string, sample: number) {
  if (spent > CAP_USD) return;
  const [model, ...flags] = label.split("+");
  const arm: Arm = ARMS[label] ?? {
    model: model!,
    effort: flags.includes("none")
      ? "none"
      : flags.includes("medium")
        ? "medium"
        : "low",
    nudge: flags.includes("nudge"),
    tell: flags.includes("tell"),
  };
  const saved = await Bun.file(join(runs, "luna", repo, "prompt.txt")).text();
  const listed = /<file_tree>\n([\s\S]*?)\n<\/file_tree>/.exec(saved)![1]!;
  // Local engines remember prompts, so a unique first line keeps every read cold.
  const user = wellFormedText(
    (local ? `Request ${crypto.randomUUID()}\n` : "") +
      (arm.compactTree
        ? saved.replace(listed, () => compactTree(listed))
        : saved),
  );
  const system =
    SYSTEM_ARCHITECTURE_PROMPT +
    (flags.includes("min") ? MINIFIED : "") +
    (arm.nudge ? NUDGE : "") +
    (arm.tell ? TELL : "") +
    (flags.includes("brief") ? BRIEF : "");
  const row: Record<string, unknown> = { label, repo, sample };
  let started = performance.now();
  let text = "";
  let first = 0;
  let accepted: unknown;
  // REUSE=1 checks saved answers again instead of paying for new ones.
  const old = join(
    runs,
    label.replaceAll("/", "_").replaceAll(":", "_"),
    `${repo.slice(0, -1)}${sample}`,
  );
  const reuse = process.env.REUSE
    ? await Bun.file(join(old, "result.json")).json()
    : null;
  try {
    if (reuse) {
      text = await Bun.file(join(old, "response.txt")).text();
      Object.assign(row, reuse, { failure: undefined });
    } else if (arm.model.startsWith("claude-")) {
      // The Claude credit that resets each month. Thinking can't be turned off.
      const stream = claude.messages.stream({
        model: arm.model,
        max_tokens: 16_000,
        output_config: {
          effort: arm.effort === "medium" ? "medium" : "low",
          format: zodOutputFormat(architectureOutputSchema),
        },
        system,
        messages: [{ role: "user", content: user }],
      });
      stream.on("text", () => (first ||= performance.now() - started));
      const message = await stream.finalMessage();
      if (message.stop_reason !== "end_turn")
        throw new Error(`stopped: ${message.stop_reason}`);
      text = message.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      const [input, output] = arm.model.includes("opus") ? [4, 20] : [2, 10];
      Object.assign(row, {
        in: message.usage.input_tokens,
        out: message.usage.output_tokens,
        usd:
          (message.usage.input_tokens * input! +
            message.usage.output_tokens * output!) /
          1e6,
      });
    } else if (arm.openai) {
      const stream = await openai.responses.create({
        model: arm.model,
        stream: true,
        prompt_cache_options: { mode: "explicit" },
        input: [
          {
            role: "system",
            content: [
              {
                type: "input_text",
                text: system,
                prompt_cache_breakpoint: { mode: "explicit" },
              },
            ],
          },
          { role: "user", content: user },
        ],
        reasoning: { effort: arm.effort },
        text: {
          verbosity: "low",
          format: zodTextFormat(
            architectureOutputSchema,
            "repository_architecture",
          ),
        },
      } as OpenAI.Responses.ResponseCreateParamsStreaming);
      for await (const event of stream) {
        if (event.type === "response.output_text.delta") {
          first ||= performance.now() - started;
          text += event.delta;
        }
        if (event.type === "response.completed") {
          const u = event.response.usage!;
          const read = u.input_tokens_details?.cached_tokens ?? 0;
          Object.assign(row, {
            in: u.input_tokens,
            out: u.output_tokens,
            usd:
              ((u.input_tokens - read) * 0.1 +
                read * 0.01 +
                u.output_tokens * 0.5) /
              1e6,
          });
        }
      }
    } else {
      const stream = await patiently(
        () =>
          client.chat.completions.create({
            model: arm.model,
            stream: true,
            max_tokens: local ? 5_000 : 9_000,
            ...(google || local || sarvam
              ? { stream_options: { include_usage: true } }
              : { usage: { include: true } }),
            ...(google
              ? { reasoning_effort: arm.effort }
              : sarvam
                ? {
                    reasoning_effort: arm.effort,
                  }
                : local
                  ? // LOCAL_BODY adds engine settings (JSON) to every local request.
                    JSON.parse(process.env.LOCAL_BODY ?? "{}")
                  : {
                      reasoning:
                        arm.effort === "none"
                          ? { enabled: false }
                          : { effort: arm.effort },
                    }),
            // "cheap" pins the lowest listed price instead of OpenRouter's own mix.
            ...(google || local || sarvam
              ? {}
              : {
                  provider: {
                    ignore: ["fireworks"],
                    ...(flags.includes("vertex")
                      ? { only: ["google-vertex"] }
                      : {}),
                    ...(flags.includes("cheap") ? { sort: "price" } : {}),
                  },
                }),
            ...(flags.includes("gbnf") ? { grammar: diagramGrammar() } : {}),
            ...(flags.includes("gbnfpaths")
              ? { grammar: diagramGrammar(listed.split("\n")) }
              : {}),
            ...(arm.tell || flags.some((flag) => flag.startsWith("gbnf"))
              ? {}
              : {
                  response_format: /gemini/.test(arm.model)
                    ? LOOSE_FORMAT
                    : FORMAT,
                }),
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          } as unknown as OpenAI.Chat.ChatCompletionCreateParamsStreaming),
        row,
      );
      started = row.sentAt as number;
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) {
          first ||= performance.now() - started;
          text += delta;
        }
        if (chunk.usage)
          Object.assign(row, {
            usage: google || local || sarvam ? chunk.usage : undefined,
            timings: (chunk as any).timings,
            inr: sarvam
              ? (chunk.usage.prompt_tokens * SARVAM_INR[arm.model]![0] +
                  chunk.usage.completion_tokens * SARVAM_INR[arm.model]![1]) /
                1e6
              : undefined,
            in: chunk.usage.prompt_tokens,
            out: chunk.usage.completion_tokens,
            think: chunk.usage.completion_tokens_details?.reasoning_tokens,
            provider: (chunk as any).provider,
            usd:
              (google && googleUsd(arm.model, chunk.usage)) ||
              (chunk.usage as any).cost ||
              (chunk.usage as any).cost_details?.upstream_inference_cost,
          });
      }
    }
    if (!reuse) spent += Number(row.usd ?? 0);
    const parsed = architectureOutputSchema.parse(
      /gemini/.test(arm.model) ? plainIds(JSON.parse(text)) : JSON.parse(text),
    );
    const tree = buildFileTreeLookup(listed);
    // PRUNE=1 drops arrows to boxes that don't exist, up to a quarter of them,
    // where production pays for a second call.
    const ids = new Set(parsed.graph.nodes.map((node) => node.id));
    const sound = parsed.graph.edges.filter(
      (edge) => ids.has(edge.from) && ids.has(edge.to),
    );
    row.dangling = parsed.graph.edges.length - sound.length;
    if (process.env.PRUNE && sound.length >= parsed.graph.edges.length * 0.75)
      parsed.graph.edges = sound;
    const graph = normalizeKnownGraphPaths(
      expandArchitectureGraph(parsed.graph),
      tree,
    );
    const check = validateDiagramGraph(graph, tree);
    row.repairable = isRepairableWithoutRetry(check.issues);
    if (check.valid || row.repairable) {
      const { sources } = await Bun.file(
        join(runs, "..", `${repo.slice(0, -3)}.json`),
      ).json();
      accepted = applyEdgeEvidence(
        row.repairable ? stripUnknownGraphPaths(graph, tree).graph : graph,
        { readPaths: sources.readPaths, references: sources.references },
        tree,
      ).graph;
    } else row.failure = "needs a repair call";
    Object.assign(row, {
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      issues: check.issues.map((issue) => issue.category),
    });
  } catch (error) {
    row.failure = String((error as Error).message).slice(0, 160);
  }
  if (!reuse) {
    row.firstMs = Math.round(first);
    row.totalMs = Math.round(performance.now() - started);
  }
  const dir = join(
    runs,
    label.replaceAll("/", "_").replaceAll(":", "_"),
    `${repo.slice(0, -1)}${sample}`,
  );
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "response.txt"), text);
  if (accepted)
    await writeFile(join(dir, "graph.json"), JSON.stringify(accepted));
  await writeFile(join(dir, "result.json"), JSON.stringify(row));
  await appendFile(
    join(import.meta.dir, "out/runs.jsonl"),
    JSON.stringify(row) + "\n",
  );
}

const jobs = Array.from({ length: Number(samples) }, (_, i) => i + 1).flatMap(
  (sample) =>
    repos.flatMap((repo) =>
      armList.split(",").map((label) => () => once(label, repo, sample)),
    ),
);
await Promise.all(
  Array.from({ length: Number(process.env.PARALLEL ?? 16) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }),
);
console.log("spent", spent.toFixed(4));
