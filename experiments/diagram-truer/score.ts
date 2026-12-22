// Core modules on the map and in the diagram, loose boxes, tokens and time of saved
// answers, read with the code in CODE. Saves the graphs beside the answers.
// bun --conditions=react-server experiments/diagram-truer/score.ts <tag@model> <set,...> [--repos]
import { existsSync } from "node:fs";
import { Glob } from "bun";
import { decode, fileOf, OUT, slugsOf } from "./load";
const [arm = "", which = "all"] = process.argv.slice(2);
const perRepo = process.argv.includes("--repos");
const [tag = ""] = arm.split("@");
const expected: Record<string, string[]> = {
  ...(await Bun.file(
    `${import.meta.dir}/../diagram-compact/expected.json`,
  ).json()),
  ...(await Bun.file(`${import.meta.dir}/expected.json`).json()),
};
const inside = (p: string, f: string) => p === f || p.startsWith(`${f}/`);
const depth = (p: string) => p.split("/").length;
const covers = (paths: string[], m: string) =>
  paths.some((p) => inside(p, m) || (inside(m, p) && depth(p) >= depth(m) - 2));
const pct = (a: number, b: number) => `${((100 * a) / (b || 1)).toFixed(0)}%`;
const median = (l: number[]) =>
  [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
for (const set of which.split(",")) {
  const t = {
    runs: 0,
    ok: 0,
    core: 0,
    mapped: 0,
    modules: 0,
    nodes: 0,
    edges: 0,
    loose: 0,
    dashed: 0,
    in: 0,
    out: 0,
  };
  const times: number[] = [];
  for (const slug of await slugsOf(set)) {
    const prompt = await Bun.file(
      `${OUT}/prompts/${tag}/${fileOf(slug)}.json`,
    ).json();
    const prepared = {
      data: { fileTree: prompt.fileTree },
      evidence: {
        map: {
          ...prompt.map,
          links: new Map(prompt.map.links),
          leads: new Map(prompt.map.leads ?? []),
        },
      },
    } as never;
    const modules = expected[slug] ?? [];
    for await (const name of new Glob(`${fileOf(slug)}__*.json`).scan(
      `${OUT}/runs/${arm}`,
    )) {
      if (name.includes(".graph.")) continue;
      const run = await Bun.file(`${OUT}/runs/${arm}/${name}`).json();
      t.runs++;
      t.in += run.in;
      t.out += run.out;
      times.push(run.totalMs);
      t.modules += modules.length;
      const mapped = modules.filter((m) =>
        covers(prompt.map.entries, m),
      ).length;
      t.mapped += mapped;
      try {
        const graph = await decode(run.text, prepared);
        await Bun.write(
          `${OUT}/runs/${arm}/${name.replace(".json", ".graph.json")}`,
          JSON.stringify(graph),
        );
        const paths = graph.nodes.flatMap(
          (n: { path: string | null }) => n.path ?? [],
        );
        const core = modules.filter((m) => covers(paths, m)).length;
        const joined = new Set(
          graph.edges.flatMap((e: { from: string; to: string }) => [
            e.from,
            e.to,
          ]),
        );
        const loose = graph.nodes.filter(
          (n: { id: string }) => !joined.has(n.id),
        ).length;
        t.ok++;
        t.core += core;
        t.nodes += graph.nodes.length;
        t.edges += graph.edges.length;
        t.loose += loose;
        t.dashed += graph.edges.filter(
          (e: { style: string }) => e.style === "dashed",
        ).length;
        if (perRepo)
          console.log(
            slug.padEnd(38),
            `core ${core}/${modules.length} on map ${mapped} nodes ${graph.nodes.length} edges ${graph.edges.length} loose ${loose}`,
          );
      } catch (error) {
        console.log(slug, "FAILED", String(error).slice(0, 150));
      }
    }
  }
  console.log(
    arm.padEnd(16),
    set.padEnd(8),
    `ok ${t.ok}/${t.runs} core ${pct(t.core, t.modules)} (on map ${pct(t.mapped, t.modules)}) nodes ${(t.nodes / t.ok).toFixed(1)} edges ${(t.edges / t.ok).toFixed(1)} loose ${(t.loose / t.ok).toFixed(2)} dashed ${(t.dashed / t.ok).toFixed(1)} in ${(t.in / t.runs).toFixed(0)} out ${(t.out / t.runs).toFixed(0)} median ${(median(times) / 1000).toFixed(1)}s`,
  );
}
if (!existsSync(OUT)) throw Error("no output");
