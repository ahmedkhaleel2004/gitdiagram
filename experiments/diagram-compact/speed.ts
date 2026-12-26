// Times one prompt under different ways of writing the same schema.
import OpenAI from "openai";
const key = (
  await Bun.file(`${process.env.HOME}/.config/gitdiagram/sarvam-api-key`).text()
).trim();
const c = new OpenAI({
  apiKey: key,
  baseURL: "https://api.sarvam.ai/v2",
  defaultHeaders: { "api-subscription-key": key },
  maxRetries: 0,
  timeout: 60_000,
});
const out = `${import.meta.dir}/out/prompts`;
const p = await Bun.file(`${out}/h3/encode__httpx.json`).json();
const old = (await Bun.file(`${out}/e2/encode__httpx.json`).json()).format;
const edit = (change: (text: string) => string) =>
  JSON.parse(change(JSON.stringify(p.format)));
const quoted = (await Bun.file(`${out}/q1/encode__httpx.json`).json()).format;
const formats: Record<string, unknown> = {
  "no quotes": quoted,
  "no limits": old,
  limits: p.format,
  "no patterns": edit((t) => t.replace(/,"pattern":"(?:[^"\\]|\\.)*"/g, "")),
};
for (const [name, format] of Object.entries(formats)) {
  const t = performance.now();
  let first = 0;
  const s = (await c.chat.completions.create({
    model: "deepseekv4.1-flash-1214",
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: "none",
    max_tokens: 3000,
    response_format: format,
    messages: [
      { role: "system", content: p.system },
      { role: "user", content: p.user },
    ],
  } as any)) as any;
  let n = 0;
  for await (const x of s) {
    if (x.choices[0]?.delta?.content) first ||= performance.now() - t;
    if (x.usage) n = x.usage.completion_tokens;
  }
  const ms = performance.now() - t;
  console.log(
    name.padEnd(16),
    "first",
    first.toFixed(0),
    "all",
    ms.toFixed(0),
    "tokens",
    n,
    "per s",
    (n / ((ms - first) / 1000)).toFixed(0),
  );
}
