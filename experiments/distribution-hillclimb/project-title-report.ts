// Three complete Search Console weeks, starting the first day after deployment.
// bun experiments/distribution-hillclimb/project-title-report.ts [--baseline]
import { createHash } from "node:crypto";
import { pages, query } from "./search-pages";
import cohort from "../../src/features/seo/project-titles.json";

const pairs = cohort.map(({ control, variant }) => [control, variant]);
const baseline = ["2026-12-03", "2026-12-09"] as const;
const trial = ["2026-12-12", "2027-01-01"] as const;
const before = pages(...baseline);
type Pages = typeof before;
function totals(data: Pages, period: string) {
  for (const arm of [0, 1]) {
    const keys = pairs.map((pair) => pair[arm]!);
    let clicks = 0,
      impressions = 0,
      missing = 0;
    for (const key of keys) {
      const page = data.get(key);
      if (!page?.impressions) {
        missing++;
        continue;
      }
      clicks += page.clicks;
      impressions += page.impressions;
    }
    console.log(period, arm ? "new" : "unchanged", {
      clicks,
      impressions,
      missing,
      ctr: impressions ? ((100 * clicks) / impressions).toFixed(3) + "%" : null,
    });
  }
}
totals(before, baseline.join(" to "));
if (pairs.flat().some((key) => !before.get(key)?.impressions))
  throw new Error("incomplete baseline");
if (process.argv.includes("--baseline")) process.exit(0);

const dates = query(...trial, "date");
if (new Set(dates.map((row) => row.keys[0])).size !== 21)
  throw new Error("Wait for all 21 days to be final in Search Console.");
const after = pages(...trial);
totals(after, trial.join(" to "));

function change(key: string) {
  const a = before.get(key)!;
  const b = after.get(key);
  if (!b?.impressions) return null;
  return 100 * (b.clicks / b.impressions - a.clicks / a.impressions);
}

// Compare within pairs. A zero-click page counts. A page with no impressions
// has no CTR, so neither member of that pair enters the estimate.
const differences: number[] = [];
for (const pair of pairs) {
  const control = change(pair[0]!);
  const variant = change(pair[1]!);
  if (control !== null && variant !== null) differences.push(variant - control);
}
const n = differences.length;
if (n < 2) throw new Error("insufficient complete pairs");
const sum = differences.reduce((s, x) => s + x, 0);
const mean = sum / n;
const se = Math.sqrt(
  differences.reduce((s, x) => s + (x - mean) ** 2, 0) / (n * (n - 1)),
);

// One deterministic random bit per pair to swap the two labels under the null.
let extreme = 0;
const draws = 10000;
for (let i = 0; i < draws; i++) {
  const bits = createHash("sha256")
    .update("t2-permutation-" + i)
    .digest();
  let score = 0;
  for (const [j, delta] of differences.entries()) {
    score += bits[j >> 3]! & (1 << (j % 8)) ? delta : -delta;
  }
  if (Math.abs(score) >= Math.abs(sum)) extreme++;
}
const p = (extreme + 1) / (draws + 1);
console.log({
  completePairs: n,
  excludedPairs: pairs.length - n,
  meanChangeInPercentagePoints: mean,
  approximate95PercentInterval: [mean - 1.96 * se, mean + 1.96 * se],
  twoSidedP: p,
});
console.log(
  p < 0.05 && Math.abs(mean) > 1.96 * se
    ? mean > 0
      ? "new titles ahead"
      : "unchanged titles ahead"
    : "inconclusive",
);
