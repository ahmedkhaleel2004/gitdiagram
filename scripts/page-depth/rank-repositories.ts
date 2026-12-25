/**
 * The repositories most worth a longer explanation, best first, one a line,
 * for `bun run walkthroughs:backfill --list`: those Google may show
 * (isGoogleRepository) under their present name, by how many visits their page
 * got from Google and from AI assistants, then by stars. Reads the browse index
 * and two files; writes only the list.
 *
 *   bun scripts/page-depth/rank-repositories.ts --google FILE --ai FILE
 *     --out FILE [--top 1000]
 *
 * --google holds {"owner/repo": [clicks, impressions]}, --ai {"owner/repo":
 * visits}.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isGoogleRepository } from "../../src/features/seo/google-index";
import renamed from "../../src/features/seo/renamed-repos.json";
import { isNoindexRepository } from "../../src/lib/noindex-repos";
import { readBrowseIndexEntries } from "../../src/server/storage/browse-diagrams";
import { numberOption, textOption } from "./run-log";

const args = process.argv.slice(2);
const [google, ai, out] = ["--google", "--ai", "--out"].map((name) => {
  const value = textOption(args, name);
  if (!value) throw new Error(`${name} is needed.`);
  return value;
});
const read = <T>(path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as Record<string, T>;
const clicks = read<[number, number]>(google!);
const visits = read<number>(ai!);
const gone = new Set<string>(renamed);

const entries = await readBrowseIndexEntries();
if (!entries) throw new Error("No browse index.");
const ranked = entries
  .filter((entry) => !entry.renamed)
  .map(({ username, repo, stargazerCount }) => {
    const key = `${username}/${repo}`.toLowerCase();
    return {
      key,
      stars: stargazerCount ?? 0,
      isKept:
        isGoogleRepository(repo, stargazerCount) &&
        !gone.has(key) &&
        !isNoindexRepository(username, repo),
      visits: (clicks[key]?.[0] ?? 0) + (visits[key] ?? 0),
    };
  })
  .filter(({ isKept }) => isKept)
  .sort((a, b) => b.visits - a.visits || b.stars - a.stars);
const top = ranked.slice(0, numberOption(args, "--top", 1_000));
writeFileSync(out!, `${top.map(({ key }) => key).join("\n")}\n`);
const seen = (list: typeof ranked) =>
  list.reduce((sum, repository) => sum + repository.visits, 0);
console.log(
  `${top.length} of ${ranked.length} kept repositories: ${top.filter((one) => one.visits > 0).length} with visits, ${seen(top)} of ${seen(ranked)} visits. The last has ${top.at(-1)?.visits} and ${top.at(-1)?.stars} stars.`,
);
