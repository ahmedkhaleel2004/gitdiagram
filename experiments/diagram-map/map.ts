// The map of each test repository, and how many of its core modules it names.
// bun --conditions=react-server experiments/diagram-map/map.ts [repo] [budget]
import { loadRepository } from "../diagram-savant/repos";
import { rankSourcePaths } from "~/server/generate/repository-context";
import { buildRepositoryMap } from "~/server/generate/repository-map";
import { createReferenceResolver } from "~/server/generate/source-references";
import old from "../diagram-compact/expected.json";
const [only = "", budget = "3000"] = process.argv.slice(2);
const live = await Bun.file(`${import.meta.dir}/live-expected.json`).json();
for (const [set, expected] of [
  ["known", old],
  ["live", live],
] as Array<[string, Record<string, string[]>]>) {
  let named = 0,
    starred = 0,
    all = 0,
    chars = 0,
    slowest = 0;
  const low: string[] = [];
  for (const [slug, modules] of Object.entries(expected)) {
    if (modules.length < 2 || (only && !slug.includes(only))) continue;
    const { texts, pathTypes } = await loadRepository(slug);
    const sizes = new Map(
      [...texts].map(([p, t]) => [p, { sha: "", size: t.length }]),
    );
    const started = performance.now();
    const map = buildRepositoryMap({
      texts,
      pathTypes,
      sourcePaths: [...texts.keys()],
      size: (p) => texts.get(p)!.length,
      nameRank: new Map(
        rankSourcePaths({ pathTypes, sourceBlobs: sizes } as never, 200).map(
          (p, i) => [p, i],
        ),
      ),
      resolve: createReferenceResolver(pathTypes),
      budget: Number(budget),
    });
    const ms = performance.now() - started;
    slowest = Math.max(slowest, ms);
    if (only)
      console.log(
        map.text,
        "\n",
        map.entries.length,
        "files",
        ms.toFixed(0),
        "ms",
      );
    const core = new Set(
      [...map.text.matchAll(/^(\d+)\*/gm)].map(
        (m) => map.entries[Number(m[1]) - 1]!,
      ),
    );
    const hit = (list: Iterable<string>) =>
      modules.filter((m) =>
        [...list].some(
          (p) =>
            p === m ||
            p.startsWith(`${m}/`) ||
            (m.startsWith(`${p}/`) &&
              p.split("/").length >= m.split("/").length - 2),
        ),
      ).length;
    const [n, s] = [hit(map.entries), hit(core)];
    named += n;
    starred += s;
    all += modules.length;
    chars += map.text.length;
    if (n < 0.75 * modules.length)
      low.push(`${slug.split("/")[1]} ${n}/${modules.length}`);
  }
  if (all)
    console.log(
      set,
      `named ${((100 * named) / all).toFixed(0)}% starred ${((100 * starred) / all).toFixed(0)}% slowest ${slowest.toFixed(0)} ms`,
      low.join(", "),
    );
}
