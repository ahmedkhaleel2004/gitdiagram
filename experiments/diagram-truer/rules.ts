// The arrow rules alone: live's saved answers and numbers, today's links. No model.
// bun --conditions=react-server experiments/diagram-truer/rules.ts <old tag> <new tag> <reading> <set,...>
import { copyFile, mkdir } from "node:fs/promises";
import {
  rankSourcePaths,
  readingRules,
} from "~/server/generate/repository-context";
import { buildRepositoryMap } from "~/server/generate/repository-map";
import {
  createReferenceResolver,
  readWorkspacePackages,
} from "~/server/generate/source-references";
import { fileOf, OUT, slugsOf } from "./load";
import { readingOf } from "./read";
const [from = "", to = "", reading = "", which = ""] = process.argv.slice(2);
for (const slug of await slugsOf(which)) {
  const saved = Bun.file(`${OUT}/prompts/${from}/${fileOf(slug)}.json`);
  if (!(await saved.exists())) continue;
  const prompt = await saved.json();
  const { texts, pathTypes, sizes } = await readingOf(reading, slug);
  const rules = readingRules(pathTypes);
  const mine = new Map([...texts].filter(([p]) => rules.isSource(p)));
  const { links, projects } = buildRepositoryMap({
    texts: mine,
    sourcePaths: [...mine.keys()],
    pathTypes,
    size: (p) => sizes.get(p) ?? 0,
    nameRank: new Map(
      rankSourcePaths({ pathTypes, sourceBlobs: new Map() }, 200).map(
        (p, i) => [p, i],
      ),
    ),
    resolve: createReferenceResolver(pathTypes, readWorkspacePackages(mine)),
    budget: 3_000,
  });
  const entries: string[] = prompt.map.entries;
  const ownerOf = (path: string) =>
    entries
      .filter((e) => path === e || path.startsWith(`${e}/`))
      .sort((a, b) => b.length - a.length)[0];
  const owners = new Map<string, string | undefined>();
  const owner = (p: string) => {
    if (!owners.has(p)) owners.set(p, ownerOf(p));
    return owners.get(p);
  };
  const usedBy = new Map<string, Set<string>>();
  const speaking = new Set<string>();
  for (const [file, list] of links) {
    const a = owner(file);
    if (!a || !list.length) continue;
    speaking.add(a);
    for (const { target } of list) {
      const b = owner(target);
      if (b && b !== a)
        (usedBy.get(b) ?? usedBy.set(b, new Set()).get(b)!).add(a);
    }
  }
  const commons =
    entries.length < 20
      ? []
      : [...usedBy].flatMap(([e, s]) =>
          s.size >= 0.5 * (speaking.size - 1) ? [e] : [],
        );
  await Bun.write(
    `${OUT}/prompts/${to}/${fileOf(slug)}.json`,
    JSON.stringify({
      ...prompt,
      map: {
        ...prompt.map,
        links: [...links],
        projects,
        commons,
        isSmall: rules.isSmall,
      },
    }),
  );
  for (const model of ["luna", "deepseek"]) {
    await mkdir(`${OUT}/runs/${to}@${model}`, { recursive: true });
    await copyFile(
      `${OUT}/runs/${from}@${model}/${fileOf(slug)}__1.json`,
      `${OUT}/runs/${to}@${model}/${fileOf(slug)}__1.json`,
    ).catch(() => undefined);
  }
}
