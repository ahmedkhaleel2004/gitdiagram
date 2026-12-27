// The map a version draws from files already read, scored without a model:
// core modules on it, known links, and lines that say what a part uses.
// CODE=<checkout> bun --conditions=react-server experiments/diagram-truer/pieces.ts <reading tag> <repo,...> [save as]
import { join } from "node:path";
import { CODE, expectedModules, fileOf, OUT, slugsOf } from "./load";
import { readingOf } from "./read";
const [tag = "", which = "", save = ""] = process.argv.slice(2);
const from = (name: string) => import(join(CODE, "src/server/generate", name));
const context = await from("repository-context.ts");
const { buildRepositoryMap } = await from("repository-map.ts");
const references = await from("source-references.ts");
const expected = await expectedModules();
const inside = (p: string, f: string) => p === f || p.startsWith(`${f}/`);
const depth = (p: string) => p.split("/").length;
for (const slug of await slugsOf(which)) {
  const { texts, pathTypes, sizes } = await readingOf(tag, slug);
  const rules = context.readingRules(pathTypes);
  const mine = new Map([...texts].filter(([p]) => rules.isSource(p)));
  const blobs = new Map([...sizes].map(([p, size]) => [p, { sha: "", size }]));
  const byName: string[] = context.rankSourcePaths(
    { pathTypes, sourceBlobs: blobs },
    200,
  );
  const started = performance.now();
  const map = buildRepositoryMap({
    texts: mine,
    sourcePaths: [...pathTypes]
      .filter(([p, t]) => t === "blob" && rules.isSource(p))
      .map(([p]) => p),
    pathTypes,
    size: (p: string) => sizes.get(p) ?? 0,
    nameRank: new Map(byName.map((p, i) => [p, i])),
    resolve: references.createReferenceResolver(
      pathTypes,
      references.readWorkspacePackages?.(mine),
    ),
    budget: Number(process.env.BUDGET ?? rules.mapCharacters),
    isSmall: rules.isSmall,
  });
  const ms = performance.now() - started;
  const core = expected[slug] ?? [];
  const hit = (list: string[]) =>
    core.filter((m) =>
      list.some(
        (p) => inside(p, m) || (inside(m, p) && depth(p) >= depth(m) - 2),
      ),
    ).length;
  const lines = (map.text as string).split("\n").filter((l) => /^\d/.test(l));
  console.log(
    JSON.stringify({
      slug,
      core: core.length,
      read: core.filter((m) => [...mine.keys()].some((p) => inside(p, m)))
        .length,
      mapped: hit(map.entries),
      starred: hit(
        lines.flatMap((l) =>
          /^\d+\*/.test(l) ? [map.entries[parseInt(l) - 1]] : [],
        ),
      ),
      links: [...map.links.values()].reduce(
        (n: number, l) => n + (l as unknown[]).length,
        0,
      ),
      lines: lines.length,
      linked: lines.filter((l) => l.includes(" > ")).length,
      characters: map.text.length,
      ms: Math.round(ms),
    }),
  );
  if (save)
    await Bun.write(`${OUT}/maps/${save}/${fileOf(slug)}.txt`, map.text);
}
