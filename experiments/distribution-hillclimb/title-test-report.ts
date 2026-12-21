// Scores the running search-title split test (TITLE_TEST in
// src/features/seo/repository-page.ts) from Search Console.
//
//   bun experiments/distribution-hillclimb/title-test-report.ts [--test id --start YYYY-MM-DD] [--lag 3] [--from YYYY-MM-DD]
//
// Needs `gsc` (ahmed-vps). `--from` scores only days from that date on.
//
// The verdict is on clicks: each group's total over every page shown in either
// period, at most 20 a page so one viral page can't decide it, after against
// before, variant against control. Reshuffling the pages between the groups
// gives the range chance alone produces.
//
// Click-through rate is printed but never decides. A title also changes how
// often Google shows a page, so a title that earns more impressions and more
// clicks can still have the lower rate.

import { pages, query } from "./search-pages";
import cohort from "../../src/features/seo/project-titles.json";
import {
  TITLE_TEST,
  titleTestArm,
} from "../../src/features/seo/repository-page";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const testId = arg("test") ?? TITLE_TEST?.id;
const startedOn = arg("start") ?? TITLE_TEST?.startedOn;
if (!testId || !startedOn)
  throw new Error("no running title test: pass --test and --start");
const lagDays = Number(arg("lag") ?? 3); // Google re-crawls before it shows a new title

const day = (iso: string, offset: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const today = new Date().toISOString().slice(0, 10);
const postStart = arg("from") ?? day(startedOn, lagDays);
// Search Console can lag by more than two days. Only compare complete days.
const dates = query(day(today, -14), today, "date");
const postEnd = dates
  .map((row) => row.keys[0]!)
  .sort()
  .at(-1);
if (!postEnd) throw new Error("no finalized Search Console data");
const postDays = (Date.parse(postEnd) - Date.parse(postStart)) / 86_400_000 + 1;
if (postDays < 3)
  throw new Error(`too early: post period ${postStart}..${postEnd}`);
const preEnd = day(startedOn, -1);
const preStart = day(preEnd, -Math.max(postDays, 7) + 1);

const pre = pages(preStart, preEnd);
const post = pages(postStart, postEnd);

// Once t2 begins, keep its entire cohort out of both sides of the t1 report.
if (postEnd >= "2026-12-11") {
  for (const key of cohort.flatMap(({ control, variant }) => [
    control,
    variant,
  ])) {
    pre.delete(key);
    post.delete(key);
  }
}

const MIN_IMPRESSIONS = 50;
const WEIGHT_CAP = Math.sqrt(2000);
const matched = [...post.keys()]
  .filter((key) => pre.has(key))
  .map((key) => {
    const a = pre.get(key)!;
    const b = post.get(key)!;
    return { key, owner: b.owner, repo: b.repo, a, b };
  })
  .filter(
    ({ a, b }) =>
      a.impressions >= MIN_IMPRESSIONS && b.impressions >= MIN_IMPRESSIONS,
  );

function estimate(arm: (owner: string, repo: string) => 0 | 1) {
  const sum = [
    { d: 0, w: 0, n: 0 },
    { d: 0, w: 0, n: 0 },
  ];
  for (const { owner, repo, a, b } of matched) {
    const change =
      Math.log((b.clicks + 0.5) / b.impressions) -
      Math.log((a.clicks + 0.5) / a.impressions);
    const weight = Math.min(
      Math.sqrt(Math.min(a.impressions, b.impressions)),
      WEIGHT_CAP,
    );
    const s = sum[arm(owner, repo)]!;
    s.d += change * weight;
    s.w += weight;
    s.n += 1;
  }
  return {
    lift: Math.exp(sum[1]!.d / sum[1]!.w - sum[0]!.d / sum[0]!.w),
    pages: [sum[0]!.n, sum[1]!.n],
  };
}

const real = estimate((owner, repo) => titleTestArm(owner, repo, testId));
if (real.pages.some((count) => !count))
  throw new Error("not enough matching pages in both groups");
const chance = Array.from(
  { length: 400 },
  (_, i) =>
    estimate((owner, repo) => titleTestArm(owner, repo, `aa-${i}`)).lift,
).sort((x, y) => x - y);

const totals = (data: typeof pre) => {
  const t = [
    { clicks: 0, impressions: 0 },
    { clicks: 0, impressions: 0 },
  ];
  for (const { owner, repo, clicks, impressions } of data.values()) {
    const s = t[titleTestArm(owner, repo, testId)]!;
    s.clicks += clicks;
    s.impressions += impressions;
  }
  return t.map(
    (s) =>
      `${s.clicks} clicks / ${s.impressions} impressions (${((100 * s.clicks) / s.impressions).toFixed(2)}%)`,
  );
};

const pct = (x: number) => `${x >= 1 ? "+" : ""}${((x - 1) * 100).toFixed(1)}%`;
console.log(`test ${testId}, started ${startedOn}`);
console.log(
  `before ${preStart}..${preEnd}: control ${totals(pre)[0]}, variant ${totals(pre)[1]}`,
);
console.log(
  `after  ${postStart}..${postEnd}: control ${totals(post)[0]}, variant ${totals(post)[1]}`,
);
console.log(
  `pages compared: control ${real.pages[0]}, variant ${real.pages[1]}`,
);
console.log(`variant vs control, click-through change: ${pct(real.lift)}`);
console.log(
  `chance alone (95% of reshuffles): ${pct(chance[10]!)} to ${pct(chance[389]!)}`,
);

type Metric = (page?: { clicks: number; impressions: number }) => number;
const everyPage = [...new Set([...pre.keys(), ...post.keys()])].map((key) => {
  const { owner, repo } = (post.get(key) ?? pre.get(key))!;
  return { key, arm: titleTestArm(owner, repo, testId) };
});

function growth(name: string, metric: Metric) {
  const values = everyPage.map(({ key }) => [
    metric(pre.get(key)),
    metric(post.get(key)),
  ]);
  const lift = (arms: number[]) => {
    const sum = [
      [0, 0],
      [0, 0],
    ];
    values.forEach(([before, after], i) => {
      sum[arms[i]!]![0]! += before!;
      sum[arms[i]!]![1]! += after!;
    });
    const [control, variant] = sum as [number[], number[]];
    return {
      sum,
      ratio: variant[1]! / variant[0]! / (control[1]! / control[0]!),
    };
  };
  const arms: number[] = everyPage.map(({ arm }) => arm);
  const { sum, ratio } = lift(arms);
  const draws: number[] = [];
  for (let i = 0; i < 2000; i++) {
    for (let j = arms.length - 1; j > 0; j--) {
      const k = Math.floor(Math.random() * (j + 1));
      [arms[j], arms[k]] = [arms[k]!, arms[j]!];
    }
    draws.push(lift(arms).ratio);
  }
  draws.sort((x, y) => x - y);
  const low = draws[50]!;
  const high = draws[1949]!;
  console.log(
    `${name}: control ${sum[0]!.join(" -> ")}, variant ${sum[1]!.join(" -> ")}; variant vs control ${pct(ratio)}, chance alone ${pct(low)} to ${pct(high)}`,
  );
  return ratio > high
    ? "variant wins"
    : ratio < low
      ? "control wins"
      : "no clear difference yet";
}

growth("impressions (at most 500 a page)", (page) =>
  Math.min(page?.impressions ?? 0, 500),
);
growth("pages with a click", (page) => (page?.clicks ? 1 : 0));
const verdict = growth("clicks (at most 20 a page)", (page) =>
  Math.min(page?.clicks ?? 0, 20),
);
console.log(`verdict, on clicks: ${verdict}`);
