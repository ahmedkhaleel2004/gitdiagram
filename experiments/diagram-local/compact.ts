// The live site's new short request (experiments/diagram-compact) sent to the local engine.
// Uses that bench's own prompts, decoder and folders, so its score.ts and judge.ts read the answers.
// BENCH=<checkout with diagram-compact> bun --conditions=react-server compact.ts <name> <samples> <fresh|tune|held|all|repo,repo> [parallel]
// GRAMMAR=schema sends the site's JSON schema; the default is the same format as a strict grammar.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
const [name = "", samples = "1", which = "fresh", parallel = "1"] =
  process.argv.slice(2);
const bench = join(process.env.BENCH!, "experiments/diagram-compact");
const { decode } = await import(join(bench, "decode.ts"));
const split = await Bun.file(join(bench, "split.json")).json();
const url = process.env.LOCAL_URL ?? "http://127.0.0.1:18899/v1";
const body = JSON.parse(process.env.LOCAL_BODY ?? "{}");
const every: string[] = [...split.tune, ...split.held, ...split.fresh];
const repos: string[] =
  which === "all"
    ? every
    : (split[which] ??
      every.filter((slug) =>
        which.split(",").some((part) => slug.includes(part)),
      ));
const arm = `final@${name}`;
const T = `[^|"\\\\\\n]`;
const GRAMMAR = [
  `root ::= "{\\"explanation\\":\\"" text{40,900} "\\",\\"groups\\":[" group ("," group){0,10} "],\\"edges\\":[" (edge ("," edge){0,47})? "]}"`,
  `text ::= [^"\\\\\\n] | "\\\\" ["\\\\/n]`,
  `group ::= "{\\"name\\":\\"" ${T}{0,60} "\\",\\"nodes\\":[" (node ("," node){0,33})? "]}"`,
  `node ::= "\\"" id " | " ${T}{1,60} " | " ${T}{1,200} (" | " shape)? "\\""`,
  `edge ::= "\\"" id " " [>~] " " id " | " ${T}{1,60} (" | " ${T}{1,200})? "\\""`,
  `id ::= [a-z] [a-z0-9_]{0,40}`,
  `shape ::= "database" | "queue" | "document" | "circle" | "hexagon"`,
].join("\n");

async function once(slug: string, sample: number) {
  const prompt = await Bun.file(
    join(bench, "out/prompts/final", `${slug.replace("/", "__")}.json`),
  ).json();
  const row: Record<string, unknown> = { arm, slug, sample };
  let text = "";
  let first = 0;
  const started = performance.now();
  try {
    const reply = await fetch(`${url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close" },
      keepalive: false,
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model: "diagram",
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: "none",
        temperature: 0.7,
        top_p: 0.8,
        top_k: 20,
        max_tokens: 2_500,
        messages: [
          { role: "system", content: prompt.system },
          // A first line of its own keeps every read cold, like a new visitor's.
          {
            role: "user",
            content: `Request ${crypto.randomUUID().slice(0, 8)}\n${prompt.user}`,
          },
        ],
        ...(process.env.GRAMMAR === "schema"
          ? { response_format: prompt.format }
          : { grammar: GRAMMAR }),
        ...body,
      }),
    });
    if (!reply.ok)
      throw Error(`${reply.status} ${(await reply.text()).slice(0, 200)}`);
    let rest = "";
    const reader = reply.body!.pipeThrough(new TextDecoderStream() as any);
    for await (const chunk of reader as any as AsyncIterable<string>) {
      rest += chunk;
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: {")) continue;
        const data = JSON.parse(line.slice(6));
        if (data.error) throw Error(JSON.stringify(data.error).slice(0, 200));
        const delta = data.choices?.[0]?.delta?.content;
        if (delta) {
          first ||= performance.now() - started;
          text += delta;
        }
        if (data.usage)
          Object.assign(row, {
            in: data.usage.prompt_tokens,
            out: data.usage.completion_tokens,
            cached: data.usage.prompt_tokens_details?.cached_tokens,
          });
      }
    }
  } catch (error) {
    row.failure = String((error as Error).message).slice(0, 200);
  }
  row.firstMs = Math.round(first);
  row.totalMs = Math.round(performance.now() - started);
  const dir = join(
    bench,
    "out/runs",
    arm,
    `${slug.replace("/", "__")}__${sample}`,
  );
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "response.txt"), text);
  if (!row.failure)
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
  await writeFile(join(dir, "result.json"), JSON.stringify(row));
  return row;
}
const jobs = Array.from({ length: Number(samples) }, (_, i) => i + 1).flatMap(
  (n) => repos.map((slug) => () => once(slug, n)),
);
const rows: any[] = [];
const t0 = performance.now();
// GROUP=3 draws three candidates of one repository side by side, as best-of-three would.
const group = Number(process.env.GROUP ?? 0);
if (group) {
  const waits: number[][] = [];
  const from = Number(process.env.FROM ?? 0);
  for (let round = 0; round < Number(samples); round++)
    for (const slug of repos) {
      const drawn = await Promise.all(
        Array.from({ length: group }, (_, i) =>
          once(slug, from + round * group + i + 1),
        ),
      );
      rows.push(...drawn);
      waits.push([
        Math.min(...drawn.map((r: any) => r.firstMs)),
        Math.max(...drawn.map((r: any) => r.totalMs)),
      ]);
    }
  for (const [i, what] of ["first words", "all candidates done"].entries()) {
    const list = waits.map((w) => w[i]! / 1000).sort((a, b) => a - b);
    console.log(
      `best of ${group}, ${what}: median ${list[list.length >> 1]!.toFixed(2)} worst ${list.at(-1)!.toFixed(2)} s`,
    );
  }
  jobs.length = 0;
}
await Promise.all(
  Array.from({ length: Number(parallel) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift())
      rows.push(await job());
  }),
);
const at = (key: string, p: number) => {
  const list = rows
    .filter((r) => r.out)
    .map((r) => r[key] / 1000)
    .sort((a, b) => a - b);
  return (
    list[Math.min(list.length - 1, Math.floor(p * list.length))] ?? 0
  ).toFixed(2);
};
const mean = (key: string) =>
  (rows.reduce((sum, r) => sum + (r[key] ?? 0), 0) / rows.length).toFixed(0);
console.log(
  `${name} x${parallel}: ok ${rows.filter((r) => !r.failure).length}/${rows.length} in ${mean("in")} (${mean("cached")} remembered) out ${mean("out")} | all median ${at("totalMs", 0.5)} p90 ${at("totalMs", 0.9)} worst ${at("totalMs", 1)} s | first words ${at("firstMs", 0.5)} worst ${at("firstMs", 1)} s | ${((performance.now() - t0) / 1000).toFixed(1)} s in all`,
);
for (const r of rows)
  if (r.failure) console.log("  ", r.slug, r.sample, r.failure);
