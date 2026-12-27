// Same production prompt on GPT-6 Luna's standard and flex lanes.
// bun --conditions=react-server experiments/diagram-flex/run.ts <label> [samples] [arms]
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { readdir, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { architectureOutputSchema } from "~/server/generate/architecture-output";
import { SYSTEM_ARCHITECTURE_PROMPT } from "~/server/generate/prompts";
import { wellFormedText } from "~/server/generate/openai";

const [label = "run", samples = "1", armsArg = "standard,flex,flex-explicit"] =
  process.argv.slice(2);
const key = (
  await Bun.file(
    `${process.env.HOME}/.config/gitdiagram/cloudflare/production.env.json`,
  ).json()
).OPENAI_API_KEY as string;
const client = new OpenAI({ apiKey: key, maxRetries: 0, timeout: 150_000 });
const saved = join(import.meta.dir, "../diagram-savant/out/runs/luna");
const repos = (await readdir(saved)).filter((name) => name.endsWith("__1"));
const PRICE = { standard: 1, flex: 0.5 };

async function once(repo: string, arm: string) {
  // A fresh first line keeps one sample from reading another's cache.
  const user =
    `<!-- ${crypto.randomUUID()} -->\n` +
    wellFormedText(await Bun.file(join(saved, repo, "prompt.txt")).text());
  const explicit = arm.endsWith("explicit");
  const tier = arm.startsWith("flex") ? "flex" : "default";
  const started = performance.now();
  let first = 0;
  let text = "";
  const row: Record<string, unknown> = {
    label,
    repo,
    arm,
    at: new Date().toISOString(),
  };
  try {
    const stream = await client.responses.create({
      model: "gpt-6-luna",
      service_tier: tier,
      stream: true,
      ...(explicit ? { prompt_cache_options: { mode: "explicit" } } : {}),
      input: [
        {
          role: "system",
          content: explicit
            ? [
                {
                  type: "input_text",
                  text: SYSTEM_ARCHITECTURE_PROMPT,
                  prompt_cache_breakpoint: { mode: "explicit" },
                },
              ]
            : SYSTEM_ARCHITECTURE_PROMPT,
        },
        { role: "user", content: user },
      ],
      reasoning: { effort: "low" },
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
        const d = u.input_tokens_details as {
          cached_tokens?: number;
          cache_write_tokens?: number;
        };
        const read = d.cached_tokens ?? 0;
        const write = d.cache_write_tokens ?? 0;
        const rate = PRICE[tier === "flex" ? "flex" : "standard"];
        Object.assign(row, {
          tier: event.response.service_tier,
          in: u.input_tokens,
          read,
          write,
          out: u.output_tokens,
          usd:
            (rate *
              ((u.input_tokens - read - write) * 0.1 +
                read * 0.01 +
                write * 0.125 +
                u.output_tokens * 0.5)) /
            1e6,
        });
      }
    }
    row.valid = architectureOutputSchema.safeParse(JSON.parse(text)).success;
  } catch (error) {
    row.error = String((error as Error).message).slice(0, 200);
    row.code = (error as { code?: string }).code;
  }
  row.firstMs = Math.round(first);
  row.totalMs = Math.round(performance.now() - started);
  await appendFile(
    join(import.meta.dir, "out/runs.jsonl"),
    JSON.stringify(row) + "\n",
  );
}

// Three repositories at a time: quick, without crowding the shared rate limit.
const jobs = Array.from({ length: Number(samples) }, () => repos)
  .flat()
  .flatMap((repo) => armsArg.split(",").map((arm) => () => once(repo, arm)));
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }),
);
