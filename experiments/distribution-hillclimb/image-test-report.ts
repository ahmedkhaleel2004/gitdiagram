// bun experiments/distribution-hillclimb/image-test-report.ts YYYY-MM-DD YYYY-MM-DD
// Search Console's Image tab, including pages with no impressions in the denominator.
import { execFileSync } from "node:child_process";
import { POPULAR } from "../../src/features/popular-repos/content";
import {
  IMAGE_TEST_ID,
  searchTestArm,
} from "../../src/features/seo/search-test";
import { isNoindexRepositoryPath } from "../../src/lib/noindex-repos";
import { SITE_URL } from "../../src/lib/site";

const [startDate, endDate] = process.argv.slice(2);
if (!startDate || !endDate || endDate < startDate)
  throw new Error("pass the first and last dates as YYYY-MM-DD");

type Row = { keys: string[]; clicks: number; impressions: number };
function query(dimension: string): Row[] {
  const body = JSON.stringify({
    startDate,
    endDate,
    type: "image",
    dataState: "final",
    dimensions: [dimension],
    rowLimit: 25000,
  });
  const data = execFileSync("gsc", ["query", body], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const rows: Row[] = JSON.parse(data).rows ?? [];
  if (rows.length === 25000) throw new Error("truncated Search Console result");
  return rows;
}
if (!query("date").some((row) => row.keys[0] === endDate))
  throw new Error("no finalized image data on the last day");
const pages = new Map(query("page").map((row) => [row.keys[0], row]));
const groups = ["control", "picture"].map((group) => ({
  group,
  pages: 0,
  appeared: 0,
  impressions: 0,
  clicks: 0,
}));
for (const { repository } of POPULAR.entries) {
  const path = "/" + repository.toLowerCase();
  if (isNoindexRepositoryPath(path)) continue;
  const group = groups[searchTestArm(repository, IMAGE_TEST_ID)]!;
  group.pages++;
  const page = pages.get(SITE_URL + path);
  if (!page) continue;
  if (page.impressions) group.appeared++;
  group.clicks += page.clicks;
  group.impressions += page.impressions;
}
console.log(IMAGE_TEST_ID, startDate, endDate);
console.table(
  groups.map((group) => ({
    ...group,
    reach: ((100 * group.appeared) / group.pages).toFixed(2) + "%",
  })),
);
