// A visitor who leaves mid-answer must free the engine: start four, drop them after 1 s, then time a new one.
const url = "http://127.0.0.1:18899";
const slug = "psf__requests";
const prompt = await Bun.file(
  `${process.env.BENCH}/experiments/diagram-compact/out/prompts/final/${slug}.json`,
).json();
const ask = (signal?: AbortSignal) =>
  fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    signal,
    keepalive: false,
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({
      model: "diagram",
      stream: true,
      reasoning_effort: "none",
      max_tokens: 2000,
      response_format: prompt.format,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: `${crypto.randomUUID()}\n${prompt.user}` },
      ],
    }),
  }).then((r) => r.text().then((t) => [r.status, t.length] as const));
const running = async () =>
  (await (await fetch(`${url}/v1/status`)).json()).concurrency ?? {};
await Promise.all(
  [1, 2, 3, 4].map(() => ask(AbortSignal.timeout(1000)).catch((e) => e.name)),
);
await Bun.sleep(400);
console.log("after leaving:", JSON.stringify(await running()).slice(0, 250));
let t = performance.now();
console.log(
  "next one:",
  (await ask())[0],
  Math.round(performance.now() - t),
  "ms",
);
t = performance.now();
const many = await Promise.all(
  Array.from({ length: 12 }, () =>
    ask().then(
      (r) => `${r[0]}@${((performance.now() - t) / 1000).toFixed(1)}s`,
    ),
  ),
);
console.log("twelve at once:", many.join(" "));
