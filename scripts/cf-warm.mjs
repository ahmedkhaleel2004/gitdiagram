#!/usr/bin/env node
// Post-deploy edge & origin cache warmer.
//
// Every Cloudflare deploy generates a new OPEN_NEXT_BUILD_ID, which empties
// per-colo page caches and dynamic ISR R2 entries (/owner/repo, /browse).
// Running this right after deploy warms the placed server, R2 page cache,
// and edge caches for the core pages, example repositories, top browse
// listings, and top explainer videos (strictly read-only GETs).
//
//   node scripts/cf-warm.mjs [--origin https://gitdiagram.com] [--concurrency 4]

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

const ORIGIN = option("origin", "https://gitdiagram.com").replace(/\/+$/, "");
const CONCURRENCY = Math.max(
  1,
  Math.min(8, Number(option("concurrency", "4")) || 4),
);
const STRICT = args.includes("--strict");
const TIMEOUT_MS = 15_000;

// Use a normal browser User-Agent so /browse HTML edge caching (which skips
// bots and missing UAs) populates too.
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CORE_PAGES = [
  "/",
  "/browse",
  "/browse?sort=stars_desc",
  "/browse?sort=recent_desc",
  "/videos",
  "/reels",
  "/advertise",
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

async function fetchOne(path, wantJson = false) {
  const startedAt = Date.now();
  try {
    const response = await fetch(`${ORIGIN}${path}`, {
      headers: { "user-agent": BROWSER_UA },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json =
      wantJson && response.ok
        ? await response.json().catch(() => null)
        : (await response.body?.cancel(), null);
    return {
      path,
      status: response.status,
      ms: Date.now() - startedAt,
      cache:
        response.headers.get("x-opennext-cache") ||
        response.headers.get("x-edge-cache") ||
        "-",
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

async function runBatch(paths) {
  const queue = [...paths];
  const results = [];
  const workers = Array.from(
    { length: Math.min(CONCURRENCY, queue.length) },
    async () => {
      while (queue.length > 0) {
        const next = queue.shift();
        if (!next) break;
        const wantJson =
          next === "/api/browse-index" || next === "/api/video/catalog";
        results.push(await fetchOne(next, wantJson));
      }
    },
  );
  await Promise.all(workers);
  return results;
}

const startedAt = Date.now();
const primaryPaths = [...CORE_APIS, ...CORE_PAGES, ...EXAMPLE_REPOS];
const firstPass = await runBatch(primaryPaths);

// Discover the top public repos and videos from the warmed catalog responses.
const discovered = new Set();
const already = new Set(primaryPaths);

const browsePayload = firstPass.find(
  (r) => r.path === "/api/browse-index",
)?.json;
if (browsePayload && Array.isArray(browsePayload.items)) {
  for (const item of browsePayload.items.slice(0, 8)) {
    if (typeof item?.username !== "string" || typeof item?.repo !== "string")
      continue;
    const owner = encodeURIComponent(item.username.toLowerCase());
    const repo = encodeURIComponent(item.repo.toLowerCase());
    const repoPath = `/${owner}/${repo}`;
    if (!already.has(repoPath)) discovered.add(repoPath);
    discovered.add(`/api/diagram-preview?username=${owner}&repo=${repo}`);
  }
}

const videoPayload = firstPass.find(
  (r) => r.path === "/api/video/catalog",
)?.json;
if (videoPayload && Array.isArray(videoPayload.cards)) {
  for (const card of videoPayload.cards.slice(0, 3)) {
    if (typeof card?.owner !== "string" || typeof card?.repo !== "string")
      continue;
    const owner = encodeURIComponent(card.owner.toLowerCase());
    const repo = encodeURIComponent(card.repo.toLowerCase());
    discovered.add(`/${owner}/${repo}/video`);
    discovered.add(`/api/video?username=${owner}&repo=${repo}`);
  }
}

const secondPass = discovered.size > 0 ? await runBatch([...discovered]) : [];

// Quick confirmation pass on core pages so any freshly rendered page settles
// into the edge colo cache immediately.
const confirmPass = await runBatch([
  "/",
  "/browse",
  "/videos",
  "/advertise",
  "/pallets/flask",
]);

const all = [...firstPass, ...secondPass];
const ok = all.filter((r) => r.status >= 200 && r.status < 400).length;
const sortedMs = all.map((r) => r.ms).sort((a, b) => a - b);
const p50 = sortedMs[Math.floor(sortedMs.length / 2)] ?? 0;
const max = sortedMs[sortedMs.length - 1] ?? 0;
const confirmSummary = confirmPass
  .map((r) => `${r.path}=${r.ms}ms(${r.cache})`)
  .join(" ");

console.log(
  `Warmed ${all.length} URLs on ${ORIGIN} in ${Date.now() - startedAt}ms (${ok}/${all.length} ok, p50=${p50}ms, max=${max}ms).`,
);
console.log(`Confirm: ${confirmSummary}`);

if (STRICT && ok < all.length) {
  process.exitCode = 1;
}
