// Sends saved prompts (prompts.ts) to the live model and keeps every answer.
// SARVAM_API_KEY=... bun --conditions=react-server experiments/diagram-compact/run.ts <tag> <samples> [tune|held|all|repo,repo] [model[+brief]]
import OpenAI from "openai";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decode } from "./decode";
import split from "./split.json";

const [
  tag = "",
  samples = "1",
  which = "all",
  modelFlag = "deepseekv4.1-flash-1214",
] = process.argv.slice(2);
const [model = "", ...flags] = modelFlag.split("+");
/** Rupees per million tokens: fresh input, remembered input, output. */
export const PRICE: Record<string, [number, number, number]> = {
  "deepseekv4.1-flash-1214": [14, 0.25, 55],
  "glm5.3-flash": [13.5, 2.5, 45],
};
const luna = model === "gpt-6-luna";
const effort = (flags.find((flag) => flag !== "brief") ?? "low") as "low";
const BRIEF =
  "\n\nThink briefly: settle the components and arrows in a few short lines, then write the answer. Do not draft the JSON while thinking.";
const home = `${process.env.HOME}/.config/gitdiagram`;
const key = luna
  ? (await Bun.file(`${home}/cloudflare/production.env.json`).json())
      .OPENAI_API_KEY
  : (await Bun.file(`${home}/sarvam-api-key`).text()).trim();
const client = new OpenAI(
  luna
    ? { apiKey: key, maxRetries: 0, timeout: 90_000 }
    : {
        apiKey: key,
        baseURL: "https://api.sarvam.ai/v2",
        defaultHeaders: { "api-subscription-key": key },
        maxRetries: 0,
        timeout: 90_000,
      },
);
const root = join(import.meta.dir, "out");
const arm = `${tag}@${modelFlag}`;
const repos =
  which === "all"
    ? [
        ...split.tune,
        ...split.held,
        ...split.fresh,
        ...split.small,
        ...split.live,
      ]
    : which in split
      ? split[which as keyof typeof split]
      : [
          ...split.tune,
          ...split.held,
          ...split.fresh,
          ...split.small,
          ...split.live,
        ].filter((slug) =>
          which.split(",").some((part) => slug.includes(part)),
        );

const load = async (slug: string) =>
  Bun.file(
    join(root, "prompts", tag, `${slug.replace("/", "__")}.json`),
  ).json();
const systemOf = (prompt: { system: string }) =>
  prompt.system + (flags.includes("brief") ? BRIEF : "");
const thinking = model === "glm5.3-flash" ? "low" : "none";
/** The part of the input every diagram shares, which the provider remembers. */
let shared = 0;
if (!luna) {
  const probe = await client.chat.completions.create({
    model,
    max_tokens: 1,
    reasoning_effort: thinking,
    response_format: (await load(repos[0]!)).format,
    messages: [
      { role: "system", content: systemOf(await load(repos[0]!)) },
      { role: "user", content: "x" },
    ],
  } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
  shared = Math.floor((probe.usage!.prompt_tokens - 8) / 128) * 128;
}

// The live site draws on the same key: never more than 4 at once in all, and a
// busy answer waits instead of asking again at once.
async function once(slug: string, sample: number): Promise<void> {
  for (let wait = 5_000; ; wait *= 2) {
    if ((await attempt(slug, sample)) !== "busy") return;
    if (wait > 40_000) throw Error("Sarvam is busy: stop and look");
    await Bun.sleep(wait);
  }
}
async function attempt(slug: string, sample: number): Promise<"busy" | void> {
  const prompt = await load(slug);
  const row: Record<string, unknown> = { arm, slug, sample };
  const started = performance.now();
  let text = "";
  let first = 0;
  const add = (delta: string) => {
    first ||= performance.now() - started;
    text += delta;
  };
  try {
    if (luna) {
      const stream = await client.responses.create({
        model,
        stream: true,
        reasoning: { effort },
        input: [
          { role: "system", content: prompt.luna ?? prompt.system },
          { role: "user", content: prompt.user },
        ],
        text: { verbosity: "low", format: prompt.textFormat },
      });
      for await (const event of stream) {
        if (event.type === "response.output_text.delta") add(event.delta);
        if (event.type === "response.completed") {
          const usage = event.response.usage!;
          Object.assign(row, {
            in: usage.input_tokens,
            out: usage.output_tokens,
            think: usage.output_tokens_details?.reasoning_tokens,
            usd: (usage.input_tokens * 0.1 + usage.output_tokens * 0.5) / 1e6,
          });
        }
      }
    } else {
      const stream = await client.chat.completions.create({
        model,
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: thinking,
        max_tokens: 9_000,
        messages: [
          { role: "system", content: systemOf(prompt) },
          { role: "user", content: prompt.user },
        ],
        response_format: prompt.format,
      } as OpenAI.Chat.ChatCompletionCreateParamsStreaming);
      for await (const chunk of stream) {
        if (chunk.choices[0]?.delta?.content)
          add(chunk.choices[0].delta.content);
        if (chunk.usage) {
          const [fresh, remembered, output] = PRICE[model]!;
          const { prompt_tokens, completion_tokens } = chunk.usage;
          Object.assign(row, {
            in: prompt_tokens,
            out: completion_tokens,
            think: chunk.usage.completion_tokens_details?.reasoning_tokens,
            cached: chunk.usage.prompt_tokens_details?.cached_tokens,
            shared,
            inr:
              ((prompt_tokens - shared) * fresh +
                shared * remembered +
                completion_tokens * output) /
              1e6,
          });
        }
      }
    }
  } catch (error) {
    if ((error as { status?: number }).status === 429) return "busy";
    row.failure = String((error as Error).message).slice(0, 200);
  }
  row.firstMs = Math.round(first);
  row.totalMs = Math.round(performance.now() - started);
  const dir = join(root, "runs", arm, `${slug.replace("/", "__")}__${sample}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "response.txt"), text);
  if (!row.failure) {
    try {
      const { graph, dropped } = decode(text, prompt);
      Object.assign(row, {
        nodes: graph.nodes.length,
        edges: graph.edges.length,
        dropped,
      });
      await writeFile(join(dir, "graph.json"), JSON.stringify(graph));
    } catch (error) {
      row.failure = String((error as Error).message).slice(0, 200);
    }
  }
  await writeFile(join(dir, "result.json"), JSON.stringify(row));
}
const jobs = Array.from({ length: Number(samples) }, (_, i) => i + 1).flatMap(
  (n) => repos.map((slug) => () => once(slug, n)),
);
await Promise.all(
  Array.from({ length: Number(process.env.PARALLEL ?? 4) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }),
);
console.log("done", arm);
