// The arrows a model wrote that the code did not draw, and why.
// bun --conditions=react-server experiments/diagram-truer/dropped.ts <tag@model> <set,...>
import { fileOf, OUT, slugsOf } from "./load";
const [arm = "", which = ""] = process.argv.slice(2);
let written = 0;
let kept = 0;
let added = 0;
for (const slug of await slugsOf(which)) {
  const base = `${OUT}/runs/${arm}/${fileOf(slug)}__1`;
  const answer = JSON.parse((await Bun.file(`${base}.json`).json()).text);
  const graph = await Bun.file(`${base}.graph.json`).json();
  const label = new Map<string, string>();
  for (const { nodes } of answer.groups)
    for (const line of nodes) {
      const [ids, name] = line.split(" | ");
      for (const id of ids.split("+")) label.set(id, name);
    }
  const name = new Map(
    graph.nodes.map((n: { id: string; label: string }) => [n.id, n.label]),
  );
  const drawn = new Set(
    graph.edges.map(
      (e: { from: string; to: string }) =>
        `${name.get(e.from)} > ${name.get(e.to)}`,
    ),
  );
  const wrote = new Set<string>();
  const lost: string[] = [];
  for (const line of answer.edges) {
    const [from, rest] = line.split(" > ");
    for (const part of rest.split(";")) {
      const [, dash, to, verb] = /^\s*(~?)\s*(\S+)\s+(.*)$/.exec(part) ?? [];
      const pair = `${label.get(from)} > ${label.get(to!)}`;
      wrote.add(pair);
      written++;
      if (drawn.has(pair)) kept++;
      else lost.push(`${dash}${pair}: ${verb}`);
    }
  }
  const extra = [...drawn].filter((pair) => !wrote.has(pair as string));
  added += extra.length;
  if (process.argv.includes("--list"))
    console.log(
      `== ${slug}\n   lost: ${lost.join(" | ")}\n   added: ${extra.join(" | ")}`,
    );
}
console.log(arm, "written", written, "drawn", kept, "added by the code", added);
