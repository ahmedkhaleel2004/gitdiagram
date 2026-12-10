/**
 * Lays out ahead of time the public diagrams stored before layouts were
 * (src/server/diagram-layout/), most-starred first: asks the site's internal
 * route, which lays each out on a render container and stores it next to the
 * diagram. Pages without one still work (the browser lays the diagram out
 * and the page asks for its layout), so this only makes their first visit
 * fast sooner. Already laid out ones answer "kept" at once.
 *
 * Reads the browse index from R2 (read only; needs the R2 settings) and
 * calls the site with CRON_SECRET. Dry run unless --apply.
 *
 *   bun scripts/backfill-diagram-layouts.ts [--limit 5000] [--concurrency 4]
 *     [--origin https://gitdiagram.com] [--done /tmp/layouts-done.txt] [--apply]
 *
 * --done keeps the repositories finished, so a rerun resumes.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { readBrowseIndexEntries } from "../src/server/storage/browse-diagrams";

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
const secret = process.env.CRON_SECRET?.trim();
if (apply && !secret) throw new Error("CRON_SECRET is not set.");

const entries = await readBrowseIndexEntries();
if (!entries) throw new Error("No browse index.");
const done = new Set(
  donePath && existsSync(donePath)
    ? readFileSync(donePath, "utf8").split("\n").filter(Boolean)
    : [],
);
const queue = entries
  .filter((entry) => !entry.renamed)
  .sort((a, b) => (b.stargazerCount ?? 0) - (a.stargazerCount ?? 0))
  .map((entry) => `${entry.username}/${entry.repo}`.toLowerCase())
  .filter((key) => !done.has(key))
  .slice(0, limit);

console.log(
  `${queue.length} repositories to lay out (of ${entries.length}), ${concurrency} at a time, at ${origin}${apply ? "" : " (dry run)"}.`,
);
if (!apply) {
  console.log(queue.slice(0, 20).join("\n"));
  process.exit(0);
}

const counts: Record<string, number> = {};
let next = 0;
async function worker() {
  while (next < queue.length) {
    const key = queue[next++]!;
    const [username, repo] = key.split("/");
    let outcome: string;
    try {
      const response = await fetch(`${origin}/api/internal/diagram-layout`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username, repo, format: "layout" }),
        signal: AbortSignal.timeout(90_000),
      });
      const body = (await response.json().catch(() => ({}))) as {
        status?: string;
        reason?: string;
        error?: string;
      };
      outcome = response.ok
        ? (body.status ?? "ok")
        : `${response.status} ${body.reason ?? body.error ?? ""}`.trim();
      if (response.ok || response.status === 404) {
        if (donePath) appendFileSync(donePath, `${key}\n`);
      }
    } catch (error) {
      outcome = `failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    counts[outcome.split(":")[0]!] = (counts[outcome.split(":")[0]!] ?? 0) + 1;
    console.log(`${next}/${queue.length} ${key}: ${outcome}`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log(JSON.stringify(counts));
