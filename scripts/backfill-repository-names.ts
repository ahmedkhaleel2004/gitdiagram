/**
 * One-off: records how GitHub spells each public diagram's repository
 * ("microsoft/TypeScript") in its stored artifact, for diagrams made before
 * generations kept it (DiagramArtifact.githubName). Titles and headings read
 * it; the addresses stay lowercase. Reads GitHub's GraphQL API 100
 * repositories per query with GITHUB_PAT, most-starred first, and writes only
 * artifacts whose name has a capital letter (an all-lowercase one already
 * reads right). Nothing else in an artifact changes, and a renamed or
 * missing repository is left alone. Needs the R2, Upstash and GITHUB_PAT
 * settings. Dry run unless --apply.
 *
 *   bun scripts/backfill-repository-names.ts --cache /tmp/names.json [--limit N] [--apply]
 *
 * The cache file keeps what GitHub answered, so a rerun resumes. Pages show
 * the new spelling once their cached copy expires (six hours at most).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { toRepoKey } from "../src/features/browse/catalog";
import { sameRepositoryName } from "../src/lib/repository-name";
import { setPublicArtifactGithubName } from "../src/server/storage/artifact-store";
import { readBrowseIndexEntries } from "../src/server/storage/browse-diagrams";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const cacheArgument = args[args.indexOf("--cache") + 1];
if (!args.includes("--cache") || !cacheArgument) {
  console.error(
    "Usage: bun scripts/backfill-repository-names.ts --cache FILE [--limit N] [--apply]",
  );
  process.exit(1);
}
const cachePath: string = cacheArgument;
const token = process.env.GITHUB_PAT?.trim();
if (!token) throw new Error("GITHUB_PAT is not set.");

const BATCH = 100;
// One query at a time, paced: GitHub limits GraphQL by server CPU time, and
// the pause leaves room for the site's own GitHub calls (as in
// backfill-browse-languages.ts).
const PAUSE_MS = 2_500;
const WRITE_CONCURRENCY = 8;

// key -> GitHub's "owner/Name", or "" when GitHub says it does not exist.
// Anything else GitHub fails to answer is left out and asked again next run.
const answered: Record<string, string> = existsSync(cachePath)
  ? (JSON.parse(readFileSync(cachePath, "utf8")) as Record<string, string>)
  : {};

const entries = await readBrowseIndexEntries();
if (!entries) throw new Error("Browse index missing.");
const limitArgument = args.includes("--limit")
  ? Number(args[args.indexOf("--limit") + 1])
  : Number.POSITIVE_INFINITY;
const wanted = entries
  .slice()
  .sort(
    (left, right) => (right.stargazerCount ?? 0) - (left.stargazerCount ?? 0),
  )
  .map(toRepoKey)
  .slice(0, limitArgument);
const missing = wanted.filter((key) => !(key in answered));
console.log(
  `${entries.length} entries, ${wanted.length} wanted, ${missing.length} to ask GitHub.`,
);

async function lookUp(keys: string[], attempt = 1): Promise<void> {
  const fields = keys
    .map((key, index) => {
      const [owner, name] = key.split("/");
      return `r${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { nameWithOwner }`;
    })
    .join("\n");
  let response: Response;
  try {
    response = await fetch("https://api.github.com/graphql", {
      signal: AbortSignal.timeout(30_000),
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "gitdiagram-backfill",
      },
      body: JSON.stringify({ query: `query {\n${fields}\n}` }),
    });
  } catch (error) {
    if (attempt > 8) throw error;
    console.log(`GitHub request failed (${String(error)}); retrying`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    return lookUp(keys, attempt + 1);
  }
  if (!response.ok) {
    if (attempt <= 8 && (response.status >= 500 || response.status === 403)) {
      const reset = Number(response.headers.get("x-ratelimit-reset"));
      const retryAfter = Number(response.headers.get("retry-after"));
      const wait =
        response.headers.get("x-ratelimit-remaining") === "0" && reset
          ? Math.max(1000, reset * 1000 - Date.now() + 1000)
          : retryAfter > 0
            ? retryAfter * 1000
            : attempt * 30_000;
      console.log(
        `GitHub ${response.status}; waiting ${Math.round(wait / 1000)} s: ${(await response.text()).slice(0, 200)}`,
      );
      await new Promise((resolve) => setTimeout(resolve, wait));
      return lookUp(keys, attempt + 1);
    }
    throw new Error(
      `GitHub GraphQL ${response.status}: ${await response.text()}`,
    );
  }
  const body = (await response.json()) as {
    data?: Record<string, { nameWithOwner: string } | null> | null;
    errors?: Array<{ type?: string; path?: unknown[] }>;
  };
  const notFound = new Set(
    (body.errors ?? [])
      .filter((error) => error.type === "NOT_FOUND")
      .map((error) => String(error.path?.[0] ?? "")),
  );
  let unanswered = 0;
  keys.forEach((key, index) => {
    const alias = `r${index}`;
    const repository = body.data?.[alias];
    if (repository) answered[key] = repository.nameWithOwner;
    else if (notFound.has(alias)) answered[key] = "";
    else unanswered++;
  });
  if (unanswered > 0) {
    console.log(
      `${unanswered} repositories unanswered (${JSON.stringify(body.errors?.slice(0, 2) ?? null).slice(0, 200)}); asked again next run`,
    );
  }
}

/** GitHub's spelling, when it has a capital and names the same repository. */
function spelling(key: string) {
  const [owner = "", repo = ""] = key.split("/");
  const githubName = sameRepositoryName(owner, repo, answered[key]);
  // A renamed repository answers under its new name: its page is still the
  // old name's, so it is left alone.
  return githubName && githubName !== key
    ? { username: owner, repo, githubName }
    : null;
}

let written = 0;
let failed = 0;
let spelled = 0;
/** Writes one batch's spellings, a few at a time. */
async function write(keys: string[]) {
  const queue = keys.flatMap((key) => spelling(key) ?? []);
  spelled += queue.length;
  if (!apply) return;
  async function writer() {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      try {
        if (await setPublicArtifactGithubName(entry)) written++;
      } catch (error) {
        failed++;
        console.log(`${entry.githubName}: ${String(error)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: WRITE_CONCURRENCY }, writer));
}

// Answered on an earlier run: written first (already written ones are
// skipped inside setPublicArtifactGithubName).
const earlier = wanted.filter((key) => key in answered);
for (let start = 0; start < earlier.length; start += BATCH) {
  await write(earlier.slice(start, start + BATCH));
}
// The rest batch by batch, so the most-starred pages are spelled first.
let done = 0;
for (let start = 0; start < missing.length; start += BATCH) {
  const batch = missing.slice(start, start + BATCH);
  await lookUp(batch);
  await write(batch);
  done += batch.length;
  if (done % 2000 < BATCH) {
    writeFileSync(cachePath, JSON.stringify(answered));
    console.log(
      `${done} / ${missing.length} asked; ${spelled} spelled with capitals, ${written} written, ${failed} failed`,
    );
  }
  await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
}
writeFileSync(cachePath, JSON.stringify(answered));
console.log(
  `${spelled} repositories spelled with capitals; ${
    apply
      ? `${written} artifacts written, ${failed} failed`
      : "dry run: pass --apply to write the artifacts"
  }.`,
);
