// What the contradiction check does to judged diagrams: verdicts of the arrows
// it keeps and removes. bun ... rule.ts <judge name> <evidence tag>
import { join } from "node:path";
import { Glob } from "bun";
import { applyEdgeEvidence } from "~/server/generate/edge-evidence";
const [name, tag] = process.argv.slice(2);
const out = join(import.meta.dir, "out");
const T: Record<string, Record<string, number>> = {};
const good: string[] = [];
for await (const file of new Glob(`*.${name}.json`).scan(join(out, "judged"))) {
  const slug = file.split(".")[0]!;
  const prompt = await Bun.file(
    join(out, "prompts", tag!, `${slug}.json`),
  ).json();
  const verdicts = new Map<string, string>();
  for (const row of await Bun.file(join(out, "judged", file)).json())
    for (const ref of row.refs)
      verdicts.set(ref.split("/").slice(0, 2).join("/"), row.status);
  for (const arm of new Set(
    [...verdicts.keys()].map((k) => k.split("/")[0]!),
  )) {
    const graph = await Bun.file(
      join(out, "runs", arm, `${slug}__1`, "graph.json"),
    ).json();
    graph.edges.forEach((e: any, i: number) => (e.index = i));
    const after = applyEdgeEvidence(
      graph,
      prompt.evidence,
      new Set(prompt.fileTree.split("\n")),
    );
    const kept = new Map(after.graph.edges.map((e: any) => [e.index, e]));
    for (const e of graph.edges) {
      const v = verdicts.get(`${arm}/${e.index}`);
      if (!v) continue;
      const k = kept.get(e.index) as any;
      const what = !k
        ? "removed"
        : k.style === "dashed" && e.style !== "dashed"
          ? "dashed now"
          : "kept";
      for (const key of [`${arm} ${what}`, `all ${what}`]) {
        T[key] ??= { yes: 0, unknown: 0, wrong: 0 };
        T[key][v]!++;
      }
      if (what !== "kept" && v === "yes")
        good.push(
          `${slug.slice(0, 9)} ${graph.nodes.find((n: any) => n.id === e.from).path} -> ${graph.nodes.find((n: any) => n.id === e.to).path} : ${e.label}`,
        );
    }
  }
}
for (const [k, t] of Object.entries(T).sort()) {
  const n = t.yes! + t.unknown! + t.wrong!;
  console.log(
    k.padEnd(52),
    String(n).padStart(4),
    `yes ${((100 * t.yes!) / n).toFixed(1)}% wrong ${((100 * t.wrong!) / n).toFixed(1)}%`,
    JSON.stringify(t),
  );
}
if (process.argv.includes("--good")) console.log([...new Set(good)].join("\n"));
