/**
 * Draws again the public diagrams stored without their structure (made before
 * March 2026: a picture, but no components or connections to read), for
 * repositories over a star threshold, most-starred first. Goes through the
 * site's own generate route as the operator, one at a time with a rest after
 * each, so visitors' runs are not slowed. A failed run leaves the stored
 * diagram as it is. Nothing is ever deleted.
 *
 * Every repository is a line in the log, so a rerun goes on where the last one
 * stopped; the cap counts what earlier runs spent. Reads the stored diagrams
 * from R2, calls the site with CRON_SECRET. Dry run unless --apply.
 *
 *   bun run diagrams:redraw-old [--min-stars 2000] [--limit N] [--gap 10]
 *     [--cap-usd 5] [--log FILE] [--origin https://gitdiagram.com] [--apply]
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { getPublicDiagramArtifact } from "../../src/server/storage/artifact-store";
import { readBrowseIndexEntries } from "../../src/server/storage/browse-diagrams";
import { numberOption, openLog, runPaced, textOption } from "./run-log";
import { lastMessage } from "./stream-end";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const minStars = numberOption(args, "--min-stars", 2_000);
const limit = numberOption(args, "--limit", Infinity);
const gapMs = numberOption(args, "--gap", 10) * 1_000;
const capUsd = numberOption(args, "--cap-usd", 5);
const origin = new URL(textOption(args, "--origin") ?? "https://gitdiagram.com")
  .origin;
const log = openLog(
  textOption(args, "--log") ??
    join(homedir(), ".local/state/gitdiagram/redrawn-diagrams.jsonl"),
);
// The first diagram stored with its graph is from March 2026. Whether one has
// it is still read from the diagram itself before it is drawn again.
const STRUCTURE_SINCE = "2026-04";
const USUAL_USD = 0.0006;
const USUAL_SECONDS = 4;
const MOST_USD = 0.05;
const RATE_LIMIT_WAITS = 5;

const entries = await readBrowseIndexEntries();
if (!entries) throw new Error("No browse index.");
const queue = entries
  .filter(
    (entry) =>
      !entry.renamed &&
      (entry.stargazerCount ?? 0) >= minStars &&
      entry.lastSuccessfulAt < STRUCTURE_SINCE,
  )
  .sort((a, b) => (b.stargazerCount ?? 0) - (a.stargazerCount ?? 0))
  .map((entry) => ({
    username: entry.username.toLowerCase(),
    repo: entry.repo.toLowerCase(),
    stars: entry.stargazerCount ?? 0,
  }))
  .filter(({ username, repo }) => !log.settled.has(`${username}/${repo}`))
  .slice(0, limit);

console.log(
  `${queue.length} old diagrams to draw again (${minStars}+ stars, ${log.settled.size} settled before), one at a time at ${origin}. About $${(queue.length * USUAL_USD).toFixed(2)} and ${((queue.length * (USUAL_SECONDS + gapMs / 1000)) / 3600).toFixed(1)} hours; stops at $${capUsd}, $${log.usd.toFixed(2)} of it spent.${apply ? "" : " Dry run: pass --apply to draw them."}`,
);
if (!apply) {
  for (const { username, repo, stars } of queue.slice(0, 20))
    console.log(`${stars}\t${username}/${repo}`);
  process.exit(0);
}
const cronSecret = process.env.CRON_SECRET?.trim();
if (!cronSecret) throw new Error("CRON_SECRET is not set.");

async function draw(username: string, repo: string) {
  for (let waits = 0; ; waits++) {
    const response = await fetch(`${origin}/api/generate/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Referer: `${origin}/${username}/${repo}`,
        Authorization: `Bearer ${cronSecret}`,
        "User-Agent": "GitDiagram operator back-fill (old diagrams)",
      },
      body: JSON.stringify({ username, repo }),
      signal: AbortSignal.timeout(330_000),
    });
    if (response.status === 429 && waits < RATE_LIMIT_WAITS) {
      await response.body?.cancel();
      const seconds = Number(response.headers.get("retry-after")) || 600;
      console.log(`rate limited, waiting ${seconds} s`);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1_000));
      continue;
    }
    const text = await response.text();
    if (!response.ok)
      return { usd: 0, error: `${response.status} ${text.slice(0, 200)}` };
    return lastMessage(text);
  }
}

const counts = { done: 0, skipped: 0, failed: 0 };
const { spentUsd, stopped } = await runPaced(
  queue,
  { concurrency: 1, gapMs, capUsd, spentUsd: log.usd, mostUsd: MOST_USD },
  async ({ username, repo }, index) => {
    const slug = `${username}/${repo}`;
    const started = Date.now();
    let outcome: keyof typeof counts = "done";
    let usd = 0;
    let note = "";
    try {
      const stored = await getPublicDiagramArtifact(username, repo);
      if (!stored || stored.graph) {
        outcome = "skipped";
        note = stored ? "has its structure" : "no stored diagram";
      } else {
        const drawn = await draw(username, repo);
        usd = drawn.usd;
        if (drawn.error) {
          outcome = "failed";
          note = drawn.error;
        }
      }
    } catch (error) {
      outcome = "failed";
      note = String(error);
    }
    counts[outcome]++;
    log.write({
      repo: slug,
      outcome,
      usd,
      ms: Date.now() - started,
      ...(note ? { note: note.slice(0, 300) } : {}),
    });
    console.log(
      `${index + 1}/${queue.length} ${slug}: ${outcome}${note ? ` (${note.slice(0, 160)})` : ""} $${usd.toFixed(4)}`,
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
