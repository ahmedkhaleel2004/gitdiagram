// Reads repositories from GitHub as production does, clock running: how long it
// takes, how much is read, and how many of the core modules have a file read.
// bun --env-file=<.env> --conditions=react-server experiments/diagram-truer/live.ts <set,...> [tag]
import { join } from "node:path";
import { CODE, fileOf, OUT, slugsOf } from "./load";
const [which = "", tag = ""] = process.argv.slice(2);
const from = (name: string) => import(join(CODE, "src/server/generate", name));
const { getGithubData } = await from("github.ts");
const { readingWorth } = await from("repository-context.ts");
const { readRepositoryEvidence } = await from("repository-evidence.ts");
const { getArchitecturePrompt } = await from("prompts.ts");
const expected = {
  ...(await Bun.file(
    `${import.meta.dir}/../diagram-compact/expected.json`,
  ).json()),
  ...(await Bun.file(`${import.meta.dir}/expected.json`).json()),
};
for (const slug of await slugsOf(which)) {
  const [username, repo] = slug.split("/") as [string, string];
  const started = performance.now();
  const cpu = process.cpuUsage();
  const githubData = await getGithubData(username, repo, undefined, undefined, {
    keepFromArchive: readingWorth,
  });
  const listed = performance.now() - started;
  const evidence = await readRepositoryEvidence({ username, repo, githubData });
  const all = performance.now() - started;
  const used = process.cpuUsage(cpu);
  const read: string[] = evidence.readPaths;
  const core: string[] = expected[slug] ?? [];
  const touched = core.filter((m) =>
    read.some((p) => p === m || p.startsWith(`${m}/`)),
  ).length;
  console.log(
    slug.padEnd(28),
    `listed ${(listed / 1000).toFixed(2)}s all ${(all / 1000).toFixed(2)}s cpu ${((used.user + used.system) / 1000).toFixed(0)}ms read ${read.length} core modules read ${touched}/${core.length} on map unread ${(evidence.map.text.match(/\?/g) ?? []).length}`,
  );
  if (tag)
    await Bun.write(
      `${OUT}/prompts/${tag}/${fileOf(slug)}.json`,
      JSON.stringify({
        system: getArchitecturePrompt(evidence.isSmall),
        user: evidence.prompt,
        map: { ...evidence.map, links: [...evidence.map.links] },
        fileTree: githubData.fileTree,
      }),
    );
}
process.exit(0);
