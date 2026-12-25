/**
 * Writes the longer explanation (src/server/walkthrough/) of public
 * repositories that have a diagram, most-starred first, and stores it next to
 * the diagram. Nothing else ever writes one: diagram runs never do, and a
 * private repository is refused. Paid from the Sarvam credit.
 *
 * Every repository is a line in the log, so a rerun goes on where the last one
 * stopped. The cap counts everything the log says was spent, earlier runs too.
 * A few at a time, so that visitors' diagrams keep their share of the model.
 * Needs the R2 settings, GITHUB_PAT and SARVAM_API_KEY (or its key file), and
 * CRON_SECRET to refresh the page. Dry run unless --apply.
 *
 *   bun run walkthroughs:backfill [--min-stars 2000] [--limit N]
 *     [--concurrency 3] [--cap-usd 5] [--log FILE] [--only owner/repo,...]
 *     [--list FILE of rank-repositories.ts, in its order]
 *     [--origin https://gitdiagram.com] [--apply]
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isNoindexRepository } from "../../src/lib/noindex-repos";
import { readBrowseIndexEntries } from "../../src/server/storage/browse-diagrams";
import { WALKTHROUGH_VERSION } from "../../src/server/walkthrough/prompts";
import {
  NoWalkthrough,
  readWalkthroughSource,
} from "../../src/server/walkthrough/source";
import {
  readWalkthrough,
  writeWalkthrough,
} from "../../src/server/walkthrough/store";
import {
  writeWalkthroughOf,
  type Spending,
} from "../../src/server/walkthrough/write";
import { numberOption, openLog, runPaced, textOption } from "./run-log";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const minStars = numberOption(args, "--min-stars", 2_000);
const limit = numberOption(args, "--limit", Infinity);
const concurrency = Math.min(
  8,
  Math.max(1, numberOption(args, "--concurrency", 3)),
);
const capUsd = numberOption(args, "--cap-usd", 5);
const origin = new URL(textOption(args, "--origin") ?? "https://gitdiagram.com")
  .origin;
// In the order they are named, whatever their stars.
const list = textOption(args, "--list");
const named =
  textOption(args, "--only")?.toLowerCase().split(",") ??
  (list
    ? readFileSync(list, "utf8").toLowerCase().split("\n").filter(Boolean)
    : undefined);
const place = new Map(named?.map((slug, index) => [slug, index]));
const log = openLog(
  textOption(args, "--log") ??
    join(homedir(), ".local/state/gitdiagram/walkthroughs.jsonl"),
  WALKTHROUGH_VERSION,
);
// Sarvam bills in rupees (src/server/generate/pricing.ts).
const INR_PER_USD = 92.6;
// Measured on 21 repositories (experiments/repo-walkthrough/README.md).
const USUAL_USD = 0.028;
const USUAL_SECONDS = 97;
const MOST_USD = 0.1;
const TIMEOUT_MS = 10 * 60_000;

const entries = await readBrowseIndexEntries();
if (!entries) throw new Error("No browse index.");
const queue = entries
  .filter((entry) => !entry.renamed)
  .map((entry) => ({
    username: entry.username.toLowerCase(),
    repo: entry.repo.toLowerCase(),
    stars: entry.stargazerCount ?? 0,
  }))
  .filter(({ username, repo, stars }) =>
    named
      ? place.has(`${username}/${repo}`)
      : stars >= minStars && !isNoindexRepository(username, repo),
  )
  .sort((a, b) =>
    named
      ? place.get(`${a.username}/${a.repo}`)! -
        place.get(`${b.username}/${b.repo}`)!
      : b.stars - a.stars,
  )
  .filter(({ username, repo }) => !log.settled.has(`${username}/${repo}`))
  .slice(0, limit);

console.log(
  `${queue.length} explanations to write (version ${WALKTHROUGH_VERSION}, ${named ? "named" : `${minStars}+ stars`}, ${log.settled.size} settled before), ${concurrency} at a time. About $${(queue.length * USUAL_USD).toFixed(2)} of the Sarvam credit and ${((queue.length * USUAL_SECONDS) / concurrency / 3600).toFixed(1)} hours; stops at $${capUsd}, $${log.usd.toFixed(2)} of it spent.${apply ? "" : " Dry run: pass --apply to write them."}`,
);
if (!apply) {
  for (const { username, repo, stars } of queue.slice(0, 20))
    console.log(`${stars}\t${username}/${repo}`);
  process.exit(0);
}

const cronSecret = process.env.CRON_SECRET?.trim();
if (!cronSecret) throw new Error("CRON_SECRET is not set.");
const apiKey =
  process.env.SARVAM_API_KEY?.trim() ||
  readFileSync(
    join(homedir(), ".config/gitdiagram/sarvam-api-key"),
    "utf8",
  ).trim();

/** Drops the page's cached copy. Without it the page follows within 6 hours. */
async function refreshPage(username: string, repo: string): Promise<string> {
  try {
    const response = await fetch(`${origin}/api/internal/revalidate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cronSecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ card: { username, repo } }),
      signal: AbortSignal.timeout(15_000),
    });
    await response.body?.cancel();
    return response.ok ? "" : `page not refreshed: ${response.status}`;
  } catch (error) {
    return `page not refreshed: ${String(error)}`;
  }
}

const counts = { done: 0, skipped: 0, failed: 0 };
const { spentUsd, stopped } = await runPaced(
  queue,
  { concurrency, gapMs: 1_000, capUsd, spentUsd: log.usd, mostUsd: MOST_USD },
  async ({ username, repo }, index) => {
    const slug = `${username}/${repo}`;
    const started = Date.now();
    const spent: Spending = { rupees: 0, inputTokens: 0, outputTokens: 0 };
    let outcome: keyof typeof counts = "done";
    let note = "";
    try {
      const stored = await readWalkthrough(username, repo);
      if (stored.error) throw stored.error;
      if (stored.walkthrough?.version === WALKTHROUGH_VERSION) {
        outcome = "skipped";
        note = "already stored";
      } else {
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        const source = await readWalkthroughSource(username, repo, signal);
        const { walkthrough } = await writeWalkthroughOf({
          slug,
          source,
          apiKey,
          signal,
          spent,
        });
        await writeWalkthrough(username, repo, walkthrough);
        note = await refreshPage(username, repo);
      }
    } catch (error) {
      outcome = error instanceof NoWalkthrough ? "skipped" : "failed";
      note = error instanceof Error ? error.message : String(error);
    }
    const usd = spent.rupees / INR_PER_USD;
    counts[outcome]++;
    log.write({
      repo: slug,
      outcome,
      usd,
      ms: Date.now() - started,
      ...(note ? { note: note.slice(0, 300) } : {}),
    });
    console.log(
      `${index + 1}/${queue.length} ${slug}: ${outcome}${note ? ` (${note.slice(0, 160)})` : ""} $${usd.toFixed(4)} ${Math.round((Date.now() - started) / 1000)} s`,
    );
    return { usd, failed: outcome === "failed" };
  },
);
console.log(`${JSON.stringify(counts)}, $${spentUsd.toFixed(2)} in all.`);
if (stopped) {
  console.error(`Stopped: ${stopped}.`);
  process.exit(1);
}
process.exit(0);
