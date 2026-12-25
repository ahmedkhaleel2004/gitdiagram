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
// The site's Worker already warms every new build itself (warmPages in
// cloudflare/worker.ts); this is the outside check, by hand or with
// CF_WARM_ORIGIN on a deploy.
//
// With a warm-up secret it sends `x-gitdiagram-warm`, so warming >120 repo
// pages/min bypasses LIMIT_REPO_PAGE. The secret belongs to its origin:
// production's (CRON_SECRET in the environment, or
// ~/.config/gitdiagram/cloudflare/production.env.json) is only ever sent to
// https://gitdiagram.com. Any other origin gets a secret only when one is
// given for it: CF_WARM_SECRET, or CF_ENV_FILE naming that origin's env file.
//
// A URL counts as warmed only when it answered 200 with the expected content
// type (a redirect or an error page warmed nothing).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

const PRODUCTION_ORIGIN = "https://gitdiagram.com";

/** CRON_SECRET from an env file, or "". */
function secretFromFile(file) {
  if (!existsSync(file)) return "";
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed?.CRON_SECRET === "string"
      ? parsed.CRON_SECRET.trim()
      : "";
  } catch {
    return "";
  }
}

/** The warm-up secret for this origin, or "" (see the top of this file). */
function loadWarmSecret(origin) {
  // Given explicitly for this run: whatever the origin.
  if (process.env.CF_WARM_SECRET?.trim())
    return process.env.CF_WARM_SECRET.trim();
  if (process.env.CF_ENV_FILE) return secretFromFile(process.env.CF_ENV_FILE);
  // Production's own secret, for production only.
  if (origin !== PRODUCTION_ORIGIN) return "";
  if (process.env.CRON_SECRET?.trim()) return process.env.CRON_SECRET.trim();
  if (process.env.CI) return "";
  return secretFromFile(
    join(homedir(), ".config/gitdiagram/cloudflare/production.env.json"),
  );
}

let ORIGIN;
try {
  ORIGIN = new URL(option("origin", PRODUCTION_ORIGIN)).origin;
} catch {
  console.error(`Not an origin: ${option("origin", PRODUCTION_ORIGIN)}`);
  process.exit(1);
}
const CRON_SECRET = loadWarmSecret(ORIGIN);
if (!CRON_SECRET && ORIGIN !== PRODUCTION_ORIGIN)
  console.log(
    `No warm-up secret for ${ORIGIN} (CF_WARM_SECRET or CF_ENV_FILE): repo pages stay under the per-address limit.`,
  );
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

/**
 * The `_rsc` Next.js 16.5 expects for an RSC request with these headers
 * (`computeCacheBustingSearchParam`; nextRscCacheBuster in
 * src/lib/cloudflare-edge.ts). Without it Next answers with a redirect.
 */
function rscCacheBuster(headers) {
  const prefetch = ["1", "2", "3", "4"].includes(
    headers["next-router-prefetch"],
  )
    ? headers["next-router-prefetch"]
    : undefined;
  const segment = headers["next-router-segment-prefetch"];
  const tree = headers["next-router-state-tree"];
  const nextUrl = headers["next-url"];
  if (!prefetch && !segment && !tree && !nextUrl) return "";
  const input = [
    prefetch ?? "0",
    segment ?? "0",
    tree ?? "0",
    nextUrl ?? "0",
  ].join(",");
  return createHash("sha256")
    .update(input)
    .digest()
    .subarray(0, 12)
    .toString("base64url");
}

const EXPECTED_TYPES = {
  html: "text/html",
  rsc: "text/x-component",
  json: "application/json",
};

async function fetchOne(
  path,
  {
    wantJson = false,
    headers = {},
    kind = wantJson || path.startsWith("/api/") ? "json" : "html",
  } = {},
) {
  const startedAt = Date.now();
  const url = new URL(path, ORIGIN);
  if (kind === "rsc") url.searchParams.set("_rsc", rscCacheBuster(headers));
  try {
    const response = await fetch(url, {
      headers: {
        "user-agent": BROWSER_UA,
        "accept-encoding": "gzip",
        ...(CRON_SECRET ? { "x-gitdiagram-warm": CRON_SECRET } : {}),
        ...headers,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const warmed =
      response.status === 200 &&
      (response.headers.get("content-type") ?? "").startsWith(
        EXPECTED_TYPES[kind],
      );
    const json =
      wantJson && warmed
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
      warmed,
      ms: Date.now() - startedAt,
      cache: tier,
      json,
    };
  } catch (error) {
    return {
      path,
      warmed: false,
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
async function discoverTopRepos(
  maxRepos,
  already,
  initialPayloads,
  deadlineMs,
) {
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
    i < indexSpecs.length &&
    discovered.length < maxRepos &&
    Date.now() < deadlineMs;
    i += 6
  ) {
    const slice = indexSpecs
      .slice(i, i + 6)
      .map((path) => ({ path, wantJson: true }));
    const responses = await runBatch(slice, { deadlineMs });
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
      kind: "rsc",
      headers: {
        rsc: "1",
        "next-router-state-tree": BROWSE_FROM_OTHER_TREE,
      },
    },
    {
      path,
      kind: "rsc",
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
    ? await discoverTopRepos(MAX_REPOS, already, browsePayloads, deadlineMs)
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
    kind: "rsc",
    headers: { rsc: "1", "next-router-state-tree": BROWSE_FROM_OTHER_TREE },
  },
  { path: "/videos" },
  { path: "/advertise" },
  { path: "/pallets/flask" },
]);

const all = [...firstPass, ...secondPass, ...repoPass];
const ok = all.filter((r) => r.warmed).length;
const failures = all
  .filter((r) => !r.warmed)
  .slice(0, 10)
  .map((r) => `${r.path} ${r.status}${r.error ? ` ${r.error}` : ""}`);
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
if (failures.length) console.log(`Not warmed: ${failures.join(", ")}`);

if (STRICT && ok < all.length) {
  process.exitCode = 1;
}
