// Draws saved prompts with the live models and keeps every answer.
// bun --conditions=react-server experiments/diagram-truer/draw.ts <tag> <set,...> <luna|deepseek> [samples]
import OpenAI from "openai";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import { join } from "node:path";
import { CODE, fileOf, OUT, slugsOf } from "./load";
const [tag = "", which = "all", model = "luna", samples = "1"] =
  process.argv.slice(2);
const output = await import(
  join(CODE, "src/server/generate/architecture-output.ts")
);
const home = `${process.env.HOME}/.config/gitdiagram`;
const luna = model === "luna";
const key = luna
  ? (await Bun.file(`${home}/cloudflare/production.env.json`).json())
      .OPENAI_API_KEY
  : (await Bun.file(`${home}/sarvam-api-key`).text()).trim();
const client = new OpenAI(
  luna
    ? { apiKey: key, maxRetries: 2, timeout: 90_000 }
    : {
        apiKey: key,
        baseURL: "https://api.sarvam.ai/v2",
        defaultHeaders: { "api-subscription-key": key },
        maxRetries: 0,
        timeout: 90_000,
      },
);
const name = "repository_architecture";
async function once(slug: string, sample: number): Promise<void> {
  const prompt = await Bun.file(
    `${OUT}/prompts/${tag}/${fileOf(slug)}.json`,
  ).json();
  const input = [
    { role: "system" as const, content: prompt.system as string },
    { role: "user" as const, content: prompt.user as string },
  ];
  const asked =
    output.architectureRequestSchema?.(Boolean(prompt.map.isSmall)) ??
    output.architectureOutputSchema;
  for (let wait = 4_000; ; wait *= 2) {
    const started = performance.now();
    let text = "";
    let first = 0;
    let usage: Record<string, number> = {};
    const add = (delta: string) => {
      first ||= performance.now() - started;
      text += delta;
    };
    try {
      if (luna) {
        const stream = await client.responses.create({
          model: "gpt-6-luna",
          stream: true,
          reasoning: { effort: "none" },
          input,
          text: {
            verbosity: "low",
            format: zodTextFormat(asked, name),
          },
        });
        for await (const event of stream) {
          if (event.type === "response.output_text.delta") add(event.delta);
          if (event.type === "response.completed")
            usage = {
              in: event.response.usage!.input_tokens,
              out: event.response.usage!.output_tokens,
            };
        }
      } else {
        const stream = await client.chat.completions.create({
          model: "deepseekv4.1-flash-1214",
          stream: true,
          stream_options: { include_usage: true },
          reasoning_effort: "none",
          max_tokens: 3_000,
          messages: input,
          response_format: zodResponseFormat(asked, name),
        });
        for await (const chunk of stream) {
          if (chunk.choices[0]?.delta?.content)
            add(chunk.choices[0].delta.content);
          if (chunk.usage)
            usage = {
              in: chunk.usage.prompt_tokens,
              out: chunk.usage.completion_tokens,
            };
        }
      }
    } catch (error) {
      if (wait > 40_000) throw error;
      await Bun.sleep(wait);
      continue;
    }
    await Bun.write(
      `${OUT}/runs/${tag}@${model}/${fileOf(slug)}__${sample}.json`,
      JSON.stringify({
        slug,
        text,
        ...usage,
        firstMs: Math.round(first),
        totalMs: Math.round(performance.now() - started),
      }),
    );
    return;
  }
}
const jobs = (await slugsOf(which)).flatMap((slug) =>
  Array.from({ length: Number(samples) }, (_, i) => () => once(slug, i + 1)),
);
// The live site draws on the same Sarvam key.
await Promise.all(
  Array.from({ length: luna ? 10 : 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift())
      await job().catch((e) => console.log(String(e).slice(0, 200)));
  }),
);
console.log("done", tag, model);
