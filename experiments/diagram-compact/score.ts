// Core modules shown and arrows a real reference backs, with tokens, time and
// rupees, for each half of the repositories.
// bun --conditions=react-server experiments/diagram-compact/score.ts <arm> ... [--repos]
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createReferenceResolver } from "~/server/generate/source-references";
import { linkFiles } from "~/server/generate/source-symbols";
import { loadRepository } from "../diagram-savant/repos";
import type { DiagramGraph } from "~/features/diagram/graph";
import expected from "./expected.json";
import split from "./split.json";

const arms = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const perRepo = process.argv.includes("--repos");
const root = join(import.meta.dir, "out");
const resolver =
  process.env.RESOLVER ??
  Bun.hash(
    (
      await Promise.all(
        ["source-references", "source-symbols"].map((name) =>
          Bun.file(
            join(import.meta.dir, `../../src/server/generate/${name}.ts`),
          ).text(),
        ),
      )
    ).join(),
  ).toString(36);
const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}/`);
const depth = (path: string) => path.split("/").length;
const known = new Map<string, Promise<Array<[string, string[]]>>>();
/** Every reference in the whole repository, read once per resolver version. */
function references(slug: string) {
  let list = known.get(slug);
  if (!list)
    known.set(
      slug,
      (list = (async () => {
        const file = Bun.file(
          join(
            root,
            "references",
            `${slug.replace("/", "__")}.${resolver}.json`,
          ),
        );
        if (await file.exists()) return file.json();
        // What an import names, and the files linkFiles finds behind it.
        const repository = await loadRepository(slug);
        const links = linkFiles(
          repository.texts,
          createReferenceResolver(repository.pathTypes),
        );
        const found = [...repository.references].map(
          ([path, targets]) =>
            [
              path,
              [
                ...new Set([
                  ...targets,
                  ...links.get(path)!.map(({ target }) => target),
                ]),
              ],
            ] as [string, string[]],
        );
        await Bun.write(file, JSON.stringify(found));
        return found;
      })()),
    );
  return list;
}
const median = (list: number[]) =>
  [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
type Row = {
  ok: boolean;
  core: number;
  modules: number;
  backed: number;
  backwards: number;
  internal: number;
  nodes: number;
  edges: number;
  dashed: number;
  in: number;
  out: number;
  think: number;
  inr: number;
  ms: number;
  first: number;
};
async function score(arm: string, slug: string): Promise<Row[]> {
  const rows: Row[] = [];
  const modules = (expected as Record<string, string[]>)[slug]!;
  for (let sample = 1; sample <= 9; sample++) {
    const dir = join(
      root,
      "runs",
      arm,
      `${slug.replace("/", "__")}__${sample}`,
    );
    if (!existsSync(join(dir, "result.json"))) continue;
    const result = await Bun.file(join(dir, "result.json")).json();
    if (/^429/.test(result.failure ?? "")) continue;
    const base = {
      in: result.in ?? 0,
      out: result.out ?? 0,
      think: result.think ?? 0,
      inr: result.inr ?? result.usd ?? 0,
      ms: result.totalMs,
      first: result.firstMs,
    };
    if (result.failure) {
      rows.push({
        ok: false,
        core: 0,
        modules: 0,
        backed: 0,
        backwards: 0,
        internal: 0,
        nodes: 0,
        edges: 0,
        dashed: 0,
        ...base,
      });
      continue;
    }
    const graph: DiagramGraph = await Bun.file(join(dir, "graph.json")).json();
    const paths = new Map(graph.nodes.map((node) => [node.id, node.path]));
    const list = await references(slug);
    const names = (a: string, b: string) =>
      list.some(
        ([file, targets]) =>
          inside(file, a) && targets.some((t) => inside(t, b) || inside(b, t)),
      );
    let internal = 0,
      backed = 0,
      backwards = 0;
    for (const edge of graph.edges) {
      const [a, b] = [paths.get(edge.from), paths.get(edge.to)];
      if (!a || !b) continue;
      internal++;
      if (a === b || names(a, b)) backed++;
      else if (names(b, a)) {
        backed++;
        backwards++;
      }
    }
    const core = modules.filter((m) =>
      graph.nodes.some(
        ({ path }) =>
          path &&
          (inside(path, m) || (inside(m, path) && depth(path) >= depth(m) - 2)),
      ),
    ).length;
    rows.push({
      ok: true,
      core,
      modules: modules.length,
      internal,
      backed,
      backwards,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      dashed: graph.edges.filter((e) => e.style === "dashed").length,
      ...base,
    });
  }
  return rows;
}
const five = [
  "Graphene-Lab/AgentBridge",
  "ShabbirHasan1/ProxyAuth",
  "devgroves/bigjsontool",
  "encode/httpx",
  "trpc/trpc",
];
const nine = [
  ...five,
  "sindresorhus/p-limit",
  "pallets/flask",
  "django/django",
  "facebook/react",
];
for (const arm of arms) {
  const all = Object.fromEntries(
    await Promise.all(
      Object.keys(expected).map(
        async (slug) => [slug, await score(arm, slug)] as const,
      ),
    ),
  );
  const groups: Array<[string, string[]]> = perRepo
    ? Object.keys(expected).map((slug) => [slug, [slug]])
    : [
        ["tune", split.tune],
        ["held", split.held],
        ["fresh", split.fresh],
        ["live", split.live],
        ["old nine", nine],
      ];
  for (const [name, slugs] of groups) {
    const rows = slugs.flatMap((slug) => all[slug]!);
    if (!rows.length) continue;
    const sum = (key: keyof Row, from = rows) =>
      from.reduce((n, row) => n + Number(row[key]), 0);
    const good = rows.filter((row) => row.ok);
    const mean = (key: keyof Row, from = good) =>
      sum(key, from) / (from.length || 1);
    const cost = mean("inr", rows);
    const usual =
      name === "old nine" ? five.flatMap((slug) => all[slug]!) : rows;
    console.log(
      `${arm.slice(0, 44).padEnd(44)} ${name.slice(0, 22).padEnd(9)} ok ${good.length}/${rows.length} core ${((100 * sum("core", usual)) / sum("modules", usual)).toFixed(0)}% backed ${((100 * sum("backed")) / sum("internal")).toFixed(0)}% back ${((100 * sum("backwards")) / sum("internal")).toFixed(0)}% nodes ${mean("nodes").toFixed(0)} edges ${mean("edges").toFixed(0)} dashed ${mean("dashed").toFixed(1)} in ${mean("in").toFixed(0)} out ${mean("out").toFixed(0)} (think ${mean("think").toFixed(0)}) first ${(median(good.map((r) => r.first)) / 1000).toFixed(1)}s all ${(median(good.map((r) => r.ms)) / 1000).toFixed(1)}s cost ${cost.toFixed(4)} per1000 ${((1000 * good.length) / sum("inr", rows)).toFixed(0)}`,
    );
  }
}
