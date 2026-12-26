// Asks the local model to check its own arrows, continuing the same conversation so the
// prompt is already read. Compares its answers with the blind judge's saved verdicts.
// bun --conditions=react-server experiments/diagram-local/selfcheck.ts <audit tag> <arm>
import { join } from "node:path";
import { Glob } from "bun";
import { SYSTEM_ARCHITECTURE_PROMPT } from "~/server/generate/prompts";

const [tag, arm] = process.argv.slice(2) as [string, string];
const out = join(import.meta.dir, "../diagram-savant/out");
const url = process.env.LOCAL_URL ?? "http://127.0.0.1:18899/v1";
const seen: Array<{ p: number; status: string }> = [];
let ms = 0;
let n = 0;
for await (const file of new Glob(`*.${tag}.audit.json`).scan(out)) {
  const slug = file.split(`.${tag}.`)[0]!;
  const run = join(out, "runs", arm, `${slug}__1`);
  const { audit } = await Bun.file(join(out, file)).json();
  if (!(await Bun.file(join(run, "graph.json")).exists())) continue;
  const graph = await Bun.file(join(run, "graph.json")).json();
  const name = (id: string) => {
    const node = graph.nodes.find((x: any) => x.id === id);
    return `${node.label} (${node.path ?? "external"})`;
  };
  const verdict = new Map<number, string>();
  for (const a of audit)
    for (const ref of a.refs)
      if (ref.startsWith(`${arm}/`))
        verdict.set(Number(ref.slice(arm.length + 1)), a.status);
  const list = graph.edges
    .map(
      (e: any, i: number) =>
        `${i} ${name(e.from)} -> ${name(e.to)} : ${e.label}`,
    )
    .join("\n");
  const started = performance.now();
  const reply = await fetch(`${url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    keepalive: false,
    body: JSON.stringify({
      model: "check",
      reasoning_effort: "none",
      temperature: 0,
      max_tokens: 700,
      logprobs: true,
      top_logprobs: 8,
      grammar: `root ::= ${graph.edges.map((_: unknown, i: number) => `"${i ? "\\n" : ""}${i} " ("yes" | "no")`).join(" ")}`,
      messages: [
        { role: "system", content: SYSTEM_ARCHITECTURE_PROMPT },
        {
          role: "user",
          content: await Bun.file(
            join(out, "runs/luna", `${slug}__1`, "prompt.txt"),
          ).text(),
        },
        {
          role: "assistant",
          content: await Bun.file(join(run, "response.txt")).text(),
        },
        {
          role: "user",
          content: `Now check each arrow against the source above. Answer yes only when the shown code or README proves this connection, in this direction, with this action. Answer no when the direction is reversed, the verb is wrong, another component makes the call, or it was only guessed.\n\n${list}`,
        },
      ],
    }),
  });
  const body: any = await reply.json();
  if (!reply.ok) throw Error(JSON.stringify(body));
  ms += performance.now() - started;
  n++;
  let i = 0;
  for (const token of body.choices[0].logprobs.content) {
    if (!/^\s*(yes|no)$/.test(token.token)) continue;
    const at = (word: string) =>
      token.top_logprobs
        .filter((t: any) => t.token.trim() === word)
        .reduce((sum: number, t: any) => sum + Math.exp(t.logprob), 0);
    const yes = at("yes");
    seen.push({
      p: yes / (yes + at("no") || 1),
      status: verdict.get(i) ?? "none",
    });
    i++;
  }
}
const judged = seen.filter((s) => s.status !== "none");
console.log(
  arm,
  "arrows",
  judged.length,
  "mean check",
  Math.round(ms / n),
  "ms",
);
for (const cut of [0, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7]) {
  const kept = judged.filter((s) => s.p >= cut);
  const good = kept.filter((s) => s.status === "yes").length;
  const lost = judged.filter((s) => s.p < cut && s.status === "yes").length;
  console.log(
    `keep p>=${cut}: ${kept.length} arrows, ${((100 * good) / kept.length).toFixed(1)}% supported, good arrows lost ${lost}`,
  );
}
