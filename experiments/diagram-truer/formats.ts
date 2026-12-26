// Several versions' prompts asked of GPT-6 Luna by turns, each turn starting with
// another one, so that the provider's speed that minute is the same for all.
// bun --conditions=react-server experiments/diagram-truer/formats.ts <tag,...> <set,...>
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import {
  architectureOutputSchema,
  architectureRequestSchema,
} from "~/server/generate/architecture-output";
import { fileOf, OUT, slugsOf } from "./load";
const [tags = "", which = ""] = process.argv.slice(2);
const names = tags.split(",");
const env = await Bun.file(
  `${process.env.HOME}/.config/gitdiagram/cloudflare/production.env.json`,
).json();
const client = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
  maxRetries: 1,
  timeout: 60_000,
});
const slugs = await slugsOf(which);
const rows = new Map<
  string,
  { ms: number; in: number; out: number; arrows: number }
>();
await Promise.all(
  [0, 1, 2].map(async (chain) => {
    for (let i = chain; i < slugs.length; i += 3)
      for (let k = 0; k < names.length; k++) {
        const name = names[(i + k) % names.length]!;
        const slug = slugs[i]!;
        const prompt = await Bun.file(
          `${OUT}/prompts/${name}/${fileOf(slug)}.json`,
        ).json();
        const isLive = prompt.map.commons === undefined;
        const started = performance.now();
        let first = 0;
        let text = "";
        let usage = { input_tokens: 0, output_tokens: 0 };
        const stream = await client.responses.create({
          model: "gpt-6-luna",
          stream: true,
          reasoning: { effort: "none" },
          input: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
          text: {
            verbosity: "low",
            format: zodTextFormat(
              isLive
                ? architectureOutputSchema
                : architectureRequestSchema(Boolean(prompt.map.isSmall)),
              "repository_architecture",
            ),
          },
        });
        for await (const event of stream) {
          if (event.type === "response.output_text.delta") {
            first ||= performance.now() - started;
            text += event.delta;
          }
          if (event.type === "response.completed")
            usage = event.response.usage!;
        }
        const ms = performance.now() - started;
        rows.set(`${name} ${slug}`, {
          ms,
          in: usage.input_tokens,
          out: usage.output_tokens,
          arrows: (JSON.parse(text).edges as string[]).reduce(
            (n, l) => n + l.split(";").length,
            0,
          ),
        });
        await Bun.write(
          `${OUT}/runs/${name}@luna/${fileOf(slug)}__${process.env.SAMPLE ?? 1}.json`,
          JSON.stringify({
            slug,
            text,
            in: usage.input_tokens,
            out: usage.output_tokens,
            firstMs: Math.round(first),
            totalMs: Math.round(ms),
          }),
        );
      }
  }),
);
const median = (l: number[]) =>
  [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]!;
for (const name of names) {
  const r = slugs.map((s) => rows.get(`${name} ${s}`)!);
  const base = slugs.map((s) => rows.get(`${names[0]} ${s}`)!);
  console.log(
    name.padEnd(5),
    r.length,
    "runs, median: in",
    median(r.map((x) => x.in)),
    "out",
    median(r.map((x) => x.out)),
    "arrows written",
    median(r.map((x) => x.arrows)),
    "whole",
    median(r.map((x) => x.ms)).toFixed(0),
    "ms,",
    median(r.map((x) => (1000 * x.out) / x.ms)).toFixed(0),
    "tokens/s; against",
    names[0],
    median(r.map((x, i) => x.ms - base[i]!.ms)).toFixed(0),
    "ms",
  );
}
