import { spawnSync } from "node:child_process";
type Row = { keys: string[]; clicks: number; impressions: number };
const NOT_REPOS = new Set([
  "guides",
  "compare",
  "architecture",
  "architecture-examples",
  "browse",
  "api",
  "blog",
]);

export function query(
  start: string,
  end: string,
  dimension: "date" | "page",
): Row[] {
  const rows: Row[] = [];
  for (;;) {
    const body = JSON.stringify({
      startRow: rows.length,
      startDate: start,
      endDate: end,
      dimensions: [dimension],
      dataState: "final",
      rowLimit: 25000,
    });
    const run = spawnSync("gsc", ["query", body], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    if (run.status !== 0)
      throw new Error(`gsc failed (${run.status ?? run.error}): ${run.stderr}`);
    const batch: Row[] = JSON.parse(run.stdout).rows ?? [];
    rows.push(...batch);
    if (batch.length < 25000) return rows;
  }
}

export function pages(start: string, end: string) {
  const rows = query(start, end, "page");
  const out = new Map<
    string,
    { clicks: number; impressions: number; owner: string; repo: string }
  >();
  for (const row of rows) {
    const match = /^https:\/\/gitdiagram\.com\/([^/]+)\/([^/?#]+)$/.exec(
      row.keys[0]!,
    );
    if (!match || NOT_REPOS.has(match[1]!) || /\.md$/i.test(match[2]!))
      continue;
    const owner = decodeURIComponent(match[1]!);
    const repo = decodeURIComponent(match[2]!);
    const key = `${owner}/${repo}`.toLowerCase();
    const prev = out.get(key);
    out.set(key, {
      owner,
      repo,
      clicks: (prev?.clicks ?? 0) + row.clicks,
      impressions: (prev?.impressions ?? 0) + row.impressions,
    });
  }
  return out;
}
