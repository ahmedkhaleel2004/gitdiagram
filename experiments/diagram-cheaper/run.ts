// The production diagram request on models cheaper than GPT-6 Luna, and on Luna
// with a cheaper request. Graphs land in diagram-savant/out/runs/<arm>, where
// its score.ts and audit.ts read them.
// bun --conditions=react-server experiments/diagram-cheaper/run.ts <samples> <repo,repo|all> <arm,arm>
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
const [samples = "1", filter = "all", armList = ""] = process.argv.slice(2);
const NUDGE =
  "\n\nCover the whole repository. Before you answer, list every main folder and source file in the index and give each distinct responsibility its own node. A repository with more than about 30 source files needs 18 to 28 nodes, a smaller one 8 to 18. A diagram with too few nodes is a failed answer. Copy every path exactly from file_tree.";
const FORMAT = zodResponseFormat(
  architectureOutputSchema,
  "repository_architecture",
);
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
const runs = join(import.meta.dir, "../diagram-savant/out/runs");
const repos = (await readdir(join(runs, "luna"))).filter(
  (name) =>
    name.endsWith("__1") &&
    (filter === "all" || filter.split(",").some((f) => name.includes(f))),
);
let spent = 0;

async function once(label: string, repo: string, sample: number) {
  if (spent > 0.15) return;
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
  const user = wellFormedText(
    arm.compactTree ? saved.replace(listed, () => compactTree(listed)) : saved,
  );
  const system =
    SYSTEM_ARCHITECTURE_PROMPT +
    (arm.nudge ? NUDGE : "") +
    (arm.tell ? TELL : "");
  const row: Record<string, unknown> = { label, repo, sample };
  const started = performance.now();
  let text = "";
  let first = 0;
  let accepted: unknown;
  try {
    if (arm.openai) {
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
      const stream = await router.chat.completions.create({
        model: arm.model,
        stream: true,
        max_tokens: 9_000,
        usage: { include: true },
        reasoning:
          arm.effort === "none" ? { enabled: false } : { effort: arm.effort },
        // "cheap" pins the lowest listed price instead of OpenRouter's own mix.
        provider: {
          ignore: ["fireworks"],
          ...(flags.includes("cheap") ? { sort: "price" } : {}),
        },
        ...(arm.tell ? {} : { response_format: FORMAT }),
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      } as unknown as OpenAI.Chat.ChatCompletionCreateParamsStreaming);
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) {
          first ||= performance.now() - started;
          text += delta;
        }
        if (chunk.usage)
          Object.assign(row, {
            in: chunk.usage.prompt_tokens,
            out: chunk.usage.completion_tokens,
            think: chunk.usage.completion_tokens_details?.reasoning_tokens,
            provider: (chunk as any).provider,
            usd:
              (chunk.usage as any).cost ||
              (chunk.usage as any).cost_details?.upstream_inference_cost,
          });
      }
    }
    spent += Number(row.usd ?? 0);
    const parsed = architectureOutputSchema.parse(JSON.parse(text));
    const tree = buildFileTreeLookup(listed);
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
  row.firstMs = Math.round(first);
  row.totalMs = Math.round(performance.now() - started);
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
  Array.from({ length: 16 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }),
);
console.log("spent", spent.toFixed(4));
