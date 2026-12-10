/**
 * Lays out ahead of time the public diagrams stored before layouts were
 * (src/server/diagram-layout/), most-starred first: asks the site's internal
 * route, which lays each out on a render container and stores it next to the
 * diagram. Pages without one still work (the browser lays the diagram out
 * and the page asks for its layout), so this only makes their first visit
 * fast sooner. Already laid out ones answer "kept" at once.
 *
 * Each ask names the layout version (this checkout's, or --version): a
 * container on another one answers 409 instead of storing a layout nobody
 * reads, and an answer for another version is never marked done. A busy
 * container (a film rendering) is asked again a little later; three wrong
 * answers in a row (401, 409, 5xx, another version) stop the run.
 *
 * Reads the browse index from R2 (read only; needs the R2 settings) and
 * calls the site with CRON_SECRET. Dry run unless --apply.
 *
 *   bun scripts/backfill-diagram-layouts.ts [--limit 5000] [--concurrency 4]
 *     [--origin https://gitdiagram.com] [--done /tmp/layouts-done.txt]
 *     [--version <layout version>] [--apply]
 *
 * --done keeps the repositories finished (per layout version), so a rerun
 * resumes.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
  judgeBackfillAnswer,
  type BackfillAnswerBody,
} from "../src/server/diagram-layout/backfill-answer";
import { readBrowseIndexEntries } from "../src/server/storage/browse-diagrams";
import { diagramLayoutVersion } from "./diagram-layout-version.mjs";

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const apply = args.includes("--apply");
const limit = Number(option("--limit") ?? 5000);
const concurrency = Math.max(
  1,
  Math.min(10, Number(option("--concurrency") ?? 4)),
);
const origin = new URL(option("--origin") ?? "https://gitdiagram.com").origin;
const donePath = option("--done");
// The version the deployed site lays out: this checkout's, if it is what
// was deployed (a 409 says it is not).
const version =
  option("--version") ?? diagramLayoutVersion(new URL("../", import.meta.url));
// Wrong answers in a row that stop the run.
const STOP_AFTER = 3;
// Asks of one repository while its container is busy.
const BUSY_TRIES = 3;
const secret = process.env.CRON_SECRET?.trim();
if (apply && !secret) throw new Error("CRON_SECRET is not set.");

const entries = await readBrowseIndexEntries();
if (!entries) throw new Error("No browse index.");
// Lines are "{version} {owner/repo}": another version's are not done.
const done = new Set(
  donePath && existsSync(donePath)
    ? readFileSync(donePath, "utf8")
        .split("\n")
        .filter((line) => line.startsWith(`${version} `))
        .map((line) => line.slice(version.length + 1))
    : [],
);
const queue = entries
  .filter((entry) => !entry.renamed)
  .sort((a, b) => (b.stargazerCount ?? 0) - (a.stargazerCount ?? 0))
  .map((entry) => `${entry.username}/${entry.repo}`.toLowerCase())
  .filter((key) => !done.has(key))
  .slice(0, limit);

console.log(
  `${queue.length} repositories to lay out with version ${version} (of ${entries.length}), ${concurrency} at a time, at ${origin}${apply ? "" : " (dry run)"}.`,
);
if (!apply) {
  console.log(queue.slice(0, 20).join("\n"));
  process.exit(0);
}

const counts: Record<string, number> = {};
let next = 0;
let wrongInARow = 0;
let stoppedBy: string | null = null;

async function ask(username: string, repo: string) {
  try {
    const response = await fetch(`${origin}/api/internal/diagram-layout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ username, repo, format: "layout", version }),
      signal: AbortSignal.timeout(90_000),
    });
    const body = (await response
      .json()
      .catch(() => ({}))) as BackfillAnswerBody;
    return judgeBackfillAnswer(
      response.status,
      body,
      version,
      response.headers.get("retry-after"),
    );
  } catch (error) {
    return {
      kind: "fatal" as const,
      outcome: `failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function worker() {
  while (next < queue.length && !stoppedBy) {
    const index = next++;
    const key = queue[index]!;
    const [username, repo] = key.split("/") as [string, string];
    let verdict = await ask(username, repo);
    for (
      let tries = 1;
      verdict.kind === "retry" && tries < BUSY_TRIES;
      tries++
    ) {
      const { waitMs } = verdict;
      console.log(
        `${key}: ${verdict.outcome}, asking again in ${waitMs / 1000} s`,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      verdict = await ask(username, repo);
    }
    if (verdict.kind === "done" && donePath)
      appendFileSync(donePath, `${version} ${key}\n`);
    if (verdict.kind === "fatal") {
      wrongInARow += 1;
      if (wrongInARow >= STOP_AFTER)
        stoppedBy = `${STOP_AFTER} wrong answers in a row, the last: ${verdict.outcome}`;
    } else if (verdict.kind === "done") {
      wrongInARow = 0;
    }
    const label = `${verdict.kind} ${verdict.outcome.split(":")[0]}`;
    counts[label] = (counts[label] ?? 0) + 1;
    console.log(
      `${index + 1}/${queue.length} ${key}: ${verdict.kind}, ${verdict.outcome}`,
    );
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log(JSON.stringify(counts));
if (stoppedBy) {
  console.error(`Stopped: ${stoppedBy}.`);
  process.exit(1);
}
