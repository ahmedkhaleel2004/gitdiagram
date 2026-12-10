#!/usr/bin/env node
// Post-deploy edge, Workers KV & origin cache warmer.
//
// Every Cloudflare deploy generates a new OPEN_NEXT_BUILD_ID, which empties
// per-colo page caches, Workers KV page entries, and dynamic ISR R2 entries
// (/owner/repo, /browse). Running this right after deploy warms the placed
// server, R2 page cache, global Workers KV (HTML, RSC, and segment prefetches),
// and edge colo caches for core pages, /browse HTML + RSC navigations, example
// repositories, top explainer videos, and the top public repositories from the
// small browse manifest (strictly read-only GETs).
//
//   node scripts/cf-warm.mjs [--origin https://gitdiagram.com]
//                            [--repos 2000] [--concurrency 6] [--max-seconds 180]
//
// When CRON_SECRET is available (env, CF_ENV_FILE, or ~/.config/gitdiagram/
// cloudflare/production.env.json), sends `x-gitdiagram-warm` so warming >120
// repo pages/min bypasses LIMIT_REPO_PAGE while still populating all caches.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

function loadCronSecret() {
  if (process.env.CRON_SECRET?.trim()) return process.env.CRON_SECRET.trim();
  if (process.env.CI) return "";
  const candidate =
    process.env.CF_ENV_FILE ??
    join(homedir(), ".config/gitdiagram/cloudflare/production.env.json");
  if (!existsSync(candidate)) return "";
  try {
    const parsed = JSON.parse(readFileSync(candidate, "utf8"));
    return typeof parsed?.CRON_SECRET === "string"
      ? parsed.CRON_SECRET.trim()
      : "";
  } catch {
    return "";
  }
}

const ORIGIN = option("origin", "https://gitdiagram.com").replace(/\/+$/, "");
const CRON_SECRET = loadCronSecret();
const CONCURRENCY = Math.max(
  1,
  Math.min(12, Number(option("concurrency", "6")) || 6),
);
// Default 2,000 top repos when authorized (bypasses 120/min LIMIT_REPO_PAGE);
// 100 when unauthenticated (e.g. CI without CRON_SECRET) so we never trip 429s.
const DEFAULT_REPOS = CRON_SECRET ? 2000 : 100;
const rawRepos = option("repos", String(DEFAULT_REPOS));
const MAX_REPOS = Math.max(
  0,
  Math.min(
    4000,
    Number.isFinite(Number(rawRepos)) ? Number(rawRepos) : DEFAULT_REPOS,
  ),
);
const MAX_SECONDS = Math.max(15, Number(option("max-seconds", "180")) || 180);
const STRICT = args.includes("--strict");
const TIMEOUT_MS = 15_000;

// Use a normal browser User-Agent so /browse HTML & RSC edge caching (which
// skips bots and missing UAs) populates too.
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// Canonical state tree for navigating to /browse from any non-/browse page.
const BROWSE_FROM_OTHER_TREE = encodeURIComponent(
  JSON.stringify(["", { children: ["__PAGE__", {}, null, null] }, null, null]),
);

const CORE_PAGES = [
  "/",
  "/browse",
  "/browse?sort=stars_desc",
  "/browse?sort=recent_desc",
  "/browse?page=2",
  "/browse?sort=stars_desc&page=2",
  "/browse?sort=recent_desc&page=2",
  "/videos",
  "/reels",
  "/advertise",
  "/most-starred-repositories",
  "/architecture-examples",
  "/visualize-codebase",
  "/best-codebase-visualization-tools",
];

const BROWSE_RSC_TARGETS = [
  "/browse",
  "/browse?sort=stars_desc",
  "/browse?sort=recent_desc",
];

const EXAMPLE_REPOS = [
  "/fastapi/fastapi",
  "/ahmedkhaleel2004/gitdiagram",
  "/pallets/flask",
  "/monkeytypegame/monkeytype",
];

const CORE_APIS = [
  "/api/browse-index",
  "/api/browse-index?sort=stars_desc",
  "/api/browse-index?sort=recent_desc",
  "/api/video/catalog",
];

async function fetchOne(path, { wantJson = false, headers = {} } = {}) {
  const startedAt = Date.now();
  try {
    const response = await fetch(`${ORIGIN}${path}`, {
      headers: {
        "user-agent": BROWSER_UA,
        "accept-encoding": "gzip",
        ...(CRON_SECRET ? { "x-gitdiagram-warm": CRON_SECRET } : {}),
        ...headers,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json =
      wantJson && response.ok
        ? await response.json().catch(() => null)
        : (await response.body?.cancel(), null);
    const timing = response.headers.get("server-timing") ?? "";
    const tier = /\bkv;/.test(timing)
      ? "KV"
      : response.headers.get("x-opennext-cache") ||
        response.headers.get("x-edge-cache") ||
        "-";
    return {
      path,
      status: response.status,
      ms: Date.now() - startedAt,
      cache: tier,
      json,
    };
  } catch (error) {
    return {
      path,
      status: 0,
      ms: Date.now() - startedAt,
      cache: "ERR",
      error: error instanceof Error ? error.message : "unknown",
      json: null,
    };
  }
}

async function runBatch(items, { deadlineMs = Infinity, logEvery = 0 } = {}) {
  const queue = [...items];
  const results = [];
  let done = 0;
  const workers = Array.from(
    { length: Math.min(CONCURRENCY, queue.length) },
    async () => {
      while (queue.length > 0 && Date.now() < deadlineMs) {
        const next = queue.shift();
        if (!next) break;
        const spec = typeof next === "string" ? { path: next } : next;
        results.push(await fetchOne(spec.path, spec));
        done += 1;
        if (logEvery > 0 && done % logEvery === 0) {
          console.log(`  warmed ${done}/${items.length} repo pages...`);
        }
      }
    },
  );
  await Promise.all(workers);
  return results;
}

/**
 * Discovers up to `maxRepos` unique busiest repositories from the small browse
 * manifest (interleaving Relevance, Most stars, and Newest pages 1..50 so
 * every list's leaders warm first without ever loading the full 280k index).
 */
async function discoverTopRepos(maxRepos, already, initialPayloads) {
  const discovered = [];
  const seen = new Set(already);
  const collect = (payload) => {
    if (!payload || !Array.isArray(payload.items)) return;
    for (const item of payload.items) {
      if (discovered.length >= maxRepos) return;
      if (typeof item?.username !== "string" || typeof item?.repo !== "string")
        continue;
      const owner = encodeURIComponent(item.username.toLowerCase());
      const repo = encodeURIComponent(item.repo.toLowerCase());
      const repoPath = `/${owner}/${repo}`;
      if (seen.has(repoPath)) continue;
      seen.add(repoPath);
      discovered.push(repoPath);
    }
  };

  for (const payload of initialPayloads) collect(payload);
  if (discovered.length >= maxRepos) return discovered;

  // Interleave pages 2..50 across Relevance, Most stars, and Newest (all in
  // the ~110 KB manifest on the placed server).
  const indexSpecs = [];
  for (let page = 2; page <= 50; page += 1) {
    indexSpecs.push(
      `/api/browse-index?page=${page}`,
      `/api/browse-index?sort=stars_desc&page=${page}`,
      `/api/browse-index?sort=recent_desc&page=${page}`,
    );
  }
  for (
    let i = 0;
    i < indexSpecs.length && discovered.length < maxRepos;
    i += 6
  ) {
    const slice = indexSpecs
      .slice(i, i + 6)
      .map((path) => ({ path, wantJson: true }));
    const responses = await runBatch(slice);
    for (const response of responses) {
      collect(response.json);
      if (discovered.length >= maxRepos) break;
    }
  }
  return discovered;
}

const startedAt = Date.now();
const deadlineMs = startedAt + MAX_SECONDS * 1000;

const primaryItems = [
  ...CORE_APIS.map((path) => ({ path, wantJson: true })),
  ...CORE_PAGES.map((path) => ({ path })),
  ...BROWSE_RSC_TARGETS.flatMap((path) => [
    {
      path,
      headers: {
        rsc: "1",
        "next-router-state-tree": BROWSE_FROM_OTHER_TREE,
      },
    },
    {
      path,
      headers: {
        rsc: "1",
        "next-router-prefetch": "1",
        "next-router-state-tree": BROWSE_FROM_OTHER_TREE,
      },
    },
  ]),
  ...EXAMPLE_REPOS.map((path) => ({ path })),
];

const firstPass = await runBatch(primaryItems, { deadlineMs });

const browsePayloads = [
  "/api/browse-index",
  "/api/browse-index?sort=stars_desc",
  "/api/browse-index?sort=recent_desc",
].map((p) => firstPass.find((r) => r.path === p)?.json);

// Top preview diagrams + videos from the first browse/video catalog pages.
const secondaryPaths = new Set();
const already = new Set([...CORE_PAGES, ...EXAMPLE_REPOS]);

const firstBrowse = browsePayloads[0];
if (firstBrowse && Array.isArray(firstBrowse.items)) {
  for (const item of firstBrowse.items.slice(0, 8)) {
    if (typeof item?.username !== "string" || typeof item?.repo !== "string")
      continue;
    const owner = encodeURIComponent(item.username.toLowerCase());
    const repo = encodeURIComponent(item.repo.toLowerCase());
    secondaryPaths.add(`/api/diagram-preview?username=${owner}&repo=${repo}`);
  }
}

const videoPayload = firstPass.find(
  (r) => r.path === "/api/video/catalog",
)?.json;
if (videoPayload && Array.isArray(videoPayload.cards)) {
  for (const card of videoPayload.cards.slice(0, 6)) {
    if (typeof card?.owner !== "string" || typeof card?.repo !== "string")
      continue;
    const owner = encodeURIComponent(card.owner.toLowerCase());
    const repo = encodeURIComponent(card.repo.toLowerCase());
    secondaryPaths.add(`/${owner}/${repo}/video`);
    secondaryPaths.add(`/api/video?username=${owner}&repo=${repo}`);
  }
}

const secondPass =
  secondaryPaths.size > 0
    ? await runBatch([...secondaryPaths], { deadlineMs })
    : [];

// Warm top public repository pages into global Workers KV (each GET triggers
// SSR and stores pre-compressed HTML + RSC + segments in KV).
const topRepos =
  MAX_REPOS > 0 && Date.now() < deadlineMs
    ? await discoverTopRepos(MAX_REPOS, already, browsePayloads)
    : [];
const repoPass =
  topRepos.length > 0
    ? await runBatch(topRepos, { deadlineMs, logEvery: 250 })
    : [];

// Quick confirmation pass on core pages + /browse RSC so freshly rendered
// pages settle into edge caches immediately.
const confirmPass = await runBatch([
  { path: "/" },
  { path: "/browse" },
  {
    path: "/browse",
    headers: { rsc: "1", "next-router-state-tree": BROWSE_FROM_OTHER_TREE },
  },
  { path: "/videos" },
  { path: "/advertise" },
  { path: "/pallets/flask" },
]);

const all = [...firstPass, ...secondPass, ...repoPass];
const ok = all.filter((r) => r.status >= 200 && r.status < 400).length;
const sortedMs = all.map((r) => r.ms).sort((a, b) => a - b);
const p50 = sortedMs[Math.floor(sortedMs.length / 2)] ?? 0;
const max = sortedMs[sortedMs.length - 1] ?? 0;
const confirmSummary = confirmPass
  .map((r) => `${r.path}=${r.ms}ms(${r.cache})`)
  .join(" ");

console.log(
  `Warmed ${all.length} URLs (${repoPass.length}/${topRepos.length} top repos) on ${ORIGIN} in ${Date.now() - startedAt}ms (${ok}/${all.length} ok, p50=${p50}ms, max=${max}ms${CRON_SECRET ? ", auth=warm" : ""}).`,
);
console.log(`Confirm: ${confirmSummary}`);

if (STRICT && ok < all.length) {
  process.exitCode = 1;
}
