// Reads repositories from GitHub as production does and saves what arrived, so
// every version of the map can be tried on the same files without asking again.
// CODE=<checkout> bun --env-file=<.env> --conditions=react-server experiments/diagram-truer/read.ts <tag> <set,...> [part/parts]
import { deserialize, serialize } from "bun:jsc";
import { join } from "node:path";
import type { GithubData } from "~/server/generate/github";
import { CODE, fileOf, OUT, slugsOf } from "./load";

export interface Reading {
  texts: Map<string, string>;
  pathTypes: Map<string, "blob" | "tree">;
  sizes: Map<string, number>;
  fileTree: string;
  readme: string;
  description?: string;
  ms: number;
}

export async function readingOf(tag: string, slug: string): Promise<Reading> {
  return deserialize(
    await Bun.file(`${OUT}/read/${tag}/${fileOf(slug)}`).arrayBuffer(),
  ) as Reading;
}

if (import.meta.main) {
  const from = (name: string) =>
    import(join(CODE, "src/server/generate", name));
  const [tag = "", which = "", part = "0/1"] = process.argv.slice(2);
  const [mine, parts] = part.split("/").map(Number) as [number, number];
  const { getGithubData } = await from("github.ts");
  const context = await from("repository-context.ts");
  const read = (await Bun.file(
    join(CODE, "src/server/generate/repository-files.ts"),
  ).exists())
    ? (await from("repository-files.ts")).readRepositoryFiles
    : (await from("repository-evidence.ts")).readFiles;
  for (const slug of (await slugsOf(which)).filter(
    (_, i) => i % parts === mine,
  )) {
    const file = `${OUT}/read/${tag}/${fileOf(slug)}`;
    if (await Bun.file(file).exists()) continue;
    const [username, repo] = slug.split("/") as [string, string];
    try {
      const started = performance.now();
      const githubData: GithubData = await getGithubData(
        username,
        repo,
        undefined,
        undefined,
        { keepFromArchive: context.readingWorth },
      );
      const { texts } = await read({
        username,
        repo,
        githubData,
        byName: context.rankSourcePaths(githubData, 200),
        isSource: context.readingRules(githubData.pathTypes).isSource,
      });
      const ms = Math.round(performance.now() - started);
      const reading: Reading = {
        texts,
        pathTypes: new Map(githubData.pathTypes),
        sizes: new Map(
          [...githubData.sourceBlobs!].map(([p, b]) => [p, b.size]),
        ),
        fileTree: githubData.fileTree,
        readme: githubData.readme,
        description: githubData.description ?? undefined,
        ms,
      };
      await Bun.write(file, serialize(reading));
      console.log(tag, slug, texts.size, `${ms} ms`);
    } catch (error) {
      console.log(tag, slug, "FAILED", String(error).slice(0, 120));
    }
  }
  process.exit(0);
}
