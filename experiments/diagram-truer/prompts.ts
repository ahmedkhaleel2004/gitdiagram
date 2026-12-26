// Saves what the code in CODE (this checkout by default) would ask about files
// already read (read.ts), so versions differ only in what they make of them.
// bun --conditions=react-server experiments/diagram-truer/prompts.ts <tag> <reading tag> <set,...> [part/parts]
import { join } from "node:path";
import { CODE, fileOf, OUT, slugsOf } from "./load";
import { readingOf } from "./read";
const [tag = "", reading = "", which = "", part = "0/1"] =
  process.argv.slice(2);
const [mine, parts] = part.split("/").map(Number) as [number, number];
const from = (name: string) => import(join(CODE, "src/server/generate", name));
const { readRepositoryEvidence } = await from("repository-evidence.ts");
const { getArchitecturePrompt } = await from("prompts.ts");
for (const slug of (await slugsOf(which)).filter(
  (_, i) => i % parts === mine,
)) {
  const r = await readingOf(reading, slug);
  const [username, repo] = slug.split("/") as [string, string];
  const encoder = new TextEncoder();
  const files = new Map(
    [...r.texts].map(([p, text]) => [p, encoder.encode(text)]),
  );
  const evidence = await readRepositoryEvidence({
    username,
    repo,
    githubData: {
      description: r.description,
      readme: r.readme,
      fileTree: r.fileTree,
      pathTypes: r.pathTypes,
      // A notebook is saved as the code in it: its size is that code's.
      sourceBlobs: new Map(
        [...r.sizes].map(([p, size]) => [
          p,
          {
            sha: "0".repeat(40),
            size: /\.ipynb$/.test(p) ? size : (files.get(p)?.length ?? size),
          },
        ]),
      ),
      archive: {
        startedAt: Date.now(),
        done: Promise.resolve(true),
        entries: [],
        files,
        commit: () => null,
        stop: () => undefined,
      },
    },
  });
  await Bun.write(
    `${OUT}/prompts/${tag}/${fileOf(slug)}.json`,
    JSON.stringify({
      system: getArchitecturePrompt(evidence.isSmall),
      user: evidence.prompt,
      map: {
        ...evidence.map,
        links: [...evidence.map.links],
        leads: [...(evidence.map.leads ?? [])],
      },
      fileTree: r.fileTree,
    }),
  );
}
