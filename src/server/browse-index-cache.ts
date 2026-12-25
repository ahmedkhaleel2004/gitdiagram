import {
  BROWSE_PAGE_SIZE,
  buildBrowseSearchParams,
  getBrowsePageFromRecentIndex,
  getBrowsePageFromPreparedIndex,
  normalizeBrowseQuery,
  prepareBrowseIndex,
  relevanceRotation,
  type PreparedBrowseIndex,
} from "~/features/browse/catalog";
import type {
  BrowsePageResult,
  BrowseQuery,
  RecentBrowseIndex,
} from "~/features/browse/catalog";
import { getBrowsePageFromCompactIndex } from "~/features/browse/compact-index";
import {
  BROWSE_INDEX_MAX_AGE_MS,
  type BrowseSearchRequest,
} from "~/features/browse/search-copy";
import { RUN_LOCAL_HEADER } from "~/lib/cloudflare-edge";
import { cloudflareContext } from "~/server/cloudflare-context";
import { sharedRead } from "~/server/shared-read";
import {
  browseIndexHasCompactCopy,
  readBrowseIndex,
  type BrowseIndexSource,
  readRecentBrowseIndex,
  RECENT_BROWSE_INDEX_SIZE,
  RELEVANT_BROWSE_INDEX_SIZE,
  STARRED_BROWSE_INDEX_SIZE,
} from "~/server/storage/browse-diagrams";

// A search waits this long for the shared copy (BrowseSearch) before it reads
// the index itself: the placed server is next to it, the local copy may be an
// ocean away and would lose on distance alone. After a failure this instance
// leaves it alone for a while, so a copy that is down or swamped is not asked
// by every search.
const SEARCH_COPY_DEADLINE_MS = 250;
const SEARCH_COPY_FAR_DEADLINE_MS = 1_000;
const SEARCH_COPY_REST_MS = 10_000;
const SEARCH_COPY_WARM_DEADLINE_MS = 10_000;

// In columns once storage has them (about 30 MB at 300k entries); the
// prepared entries of the JSON snapshot until then (about 100 MB, which no
// longer fits beside anything else in a 128 MB isolate).
let cachedBrowseIndex: {
  source: BrowseIndexSource | null;
  expiresAt: number;
  preparedIndex: PreparedBrowseIndex | null;
} | null = null;
let cachedRecentBrowseIndex: {
  index: RecentBrowseIndex | null;
  expiresAt: number;
} | null = null;
let browseIndexCacheGeneration = 0;
let revalidatedAt = -Infinity;
let searchCopyRestsUntil = 0;
let searchCopyAbsenceLogged = false;

// One read in flight per instance; a read started before the cache was
// dropped (`forget`) finishes for its callers but is not kept.
//
// The recent index (a 51 KB manifest) is read straight from storage and kept
// in this instance's memory, not in Next's data cache. Behind `unstable_cache`
// the browse page's entry stopped being rewritten on Workers (2026-10-05:
// the Newest list sat 100 minutes behind while the index in storage was
// current). `unstable_cache` answers a stale entry at once and refreshes it
// in the background; the page asks from inside a Suspense boundary, after
// Next has collected the refreshes it keeps a request alive for, so the
// likely cause is that refresh being dropped with the request. A read the
// caller awaits cannot be lost that way.
const sharedRecentBrowseIndexRead = sharedRead(() => {
  const readGeneration = browseIndexCacheGeneration;
  return readRecentBrowseIndex().then((index) => {
    if (readGeneration === browseIndexCacheGeneration) {
      cachedRecentBrowseIndex = {
        index,
        expiresAt: Date.now() + BROWSE_INDEX_MAX_AGE_MS,
      };
    }
    return index;
  });
});

const sharedBrowseIndexRead = sharedRead(() => {
  const readGeneration = browseIndexCacheGeneration;
  const freshRecent =
    cachedRecentBrowseIndex && cachedRecentBrowseIndex.expiresAt > Date.now()
      ? cachedRecentBrowseIndex
      : null;
  const readPromise = freshRecent?.index
    ? readBrowseIndex(freshRecent.index)
    : readBrowseIndex();
  return readPromise.then((source) => {
    if (readGeneration === browseIndexCacheGeneration) {
      const defaultExpiresAt = Date.now() + BROWSE_INDEX_MAX_AGE_MS;
      // When reusing a manifest's snapshot hint, never extend cache lifetime
      // past that manifest's own expiry (keeps full-index staleness <= 5 min).
      const expiresAt = freshRecent
        ? Math.min(defaultExpiresAt, freshRecent.expiresAt)
        : defaultExpiresAt;
      cachedBrowseIndex = {
        source,
        expiresAt,
        preparedIndex: Array.isArray(source)
          ? prepareBrowseIndex(source, "recent_desc")
          : null,
      };
    }
    return source;
  });
});

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

/**
 * On `gitdiagram-server`, the placed server (BROWSE_INDEX_MANIFEST_ONLY in
 * wrangler.server.jsonc), only the small manifest is ever read. Its few
 * isolates run the whole site at once, and the whole index (300,000 entries,
 * tens of MB once parsed) can take one past 128 MB, which kills every
 * request in it. What the manifest cannot answer comes from the copy of the
 * server that runs where the visitor is (`gitdiagram-server-local`), which
 * reads the whole index for searches anyway.
 */
function manifestOnly(): boolean {
  return cloudflareContext()?.env?.BROWSE_INDEX_MANIFEST_ONLY === "1";
}

/**
 * A browse page the manifest could not answer, from `gitdiagram-server-local`:
 * asked through the site's Worker as `/api/browse-index`, marked so it runs
 * there (RUN_LOCAL_HEADER). Null, logged, when it cannot be had.
 */
async function browsePageFromLocalServer(
  query: ReturnType<typeof normalizeBrowseQuery>,
): Promise<BrowsePageResult | null> {
  const env = cloudflareContext()?.env as
    { WORKER_SELF_REFERENCE?: Fetcher; SITE_ORIGIN?: unknown } | undefined;
  const fail = (reason: string) => {
    console.error(
      JSON.stringify({
        event: "browse.local_page_failed",
        sort: query.sort,
        page: query.page,
        reason,
      }),
    );
    return null;
  };
  if (!env?.WORKER_SELF_REFERENCE) return fail("no WORKER_SELF_REFERENCE");
  const params = buildBrowseSearchParams(query);
  // The same hour's draw of the default order as this render.
  if (query.rotation !== null) params.set("rotation", String(query.rotation));
  const origin =
    typeof env.SITE_ORIGIN === "string"
      ? env.SITE_ORIGIN
      : "https://gitdiagram.com";
  const url = new URL(`/api/browse-index?${params}`, origin);
  try {
    const response = await env.WORKER_SELF_REFERENCE.fetch(
      new Request(url, {
        headers: { [RUN_LOCAL_HEADER]: "1" },
        redirect: "manual",
      }),
    );
    if (response.status !== 200) {
      await response.body?.cancel();
      return fail(`status ${response.status}`);
    }
    const result = (await response.json()) as BrowsePageResult;
    if (!result || !Array.isArray(result.items)) return fail("bad answer");
    return result;
  } catch (error) {
    return fail(error instanceof Error ? error.message : "unknown");
  }
}

interface SearchCopyNamespace {
  idFromName(name: string): unknown;
  get(id: unknown, options?: { locationHint: string }): Fetcher;
}

/**
 * Asks the one loaded copy of the index (workers/browse-search): a page for
 * `ask`, or without it to check storage now. Null when it cannot answer in
 * time, logged; the caller then reads the index itself, as every instance did
 * before there was a shared copy.
 */
async function askSearchCopy(
  ask: BrowseSearchRequest | null,
): Promise<unknown> {
  const context = cloudflareContext();
  const copies = context?.env?.BROWSE_SEARCH as SearchCopyNamespace | undefined;
  if (!copies) {
    // Expected off Workers (a render container, a local server). Once each.
    if (!searchCopyAbsenceLogged)
      console[context ? "error" : "log"](
        JSON.stringify({ event: "browse.search_copy.absent" }),
      );
    searchCopyAbsenceLogged = true;
    return null;
  }
  if (ask && Date.now() < searchCopyRestsUntil) return null;
  const deadline = !ask
    ? SEARCH_COPY_WARM_DEADLINE_MS
    : manifestOnly()
      ? SEARCH_COPY_DEADLINE_MS
      : SEARCH_COPY_FAR_DEADLINE_MS;
  const startedAt = Date.now();
  let reason: string;
  try {
    // Whoever asks first decides where it lives, for good: right by the placed
    // server, or as near as a hint from anywhere else can put it.
    const copy = copies.get(
      copies.idFromName("browse-index"),
      manifestOnly() ? undefined : { locationHint: "enam" },
    );
    const response = await copy.fetch(
      new Request("https://browse-search.internal/", {
        method: ask ? "POST" : "GET",
        body: ask && JSON.stringify(ask),
        signal: AbortSignal.timeout(deadline),
      }),
    );
    if (response.status === 200) return await response.json();
    await response.body?.cancel();
    // It is up and loading, and said so at once.
    if (response.status === 204) {
      console.log(JSON.stringify({ event: "browse.search_copy.loading" }));
      return null;
    }
    reason = `status ${response.status}`;
  } catch (error) {
    reason = error instanceof Error ? error.message : "unknown";
  }
  if (ask) searchCopyRestsUntil = Date.now() + SEARCH_COPY_REST_MS;
  console.error(
    JSON.stringify({
      event: "browse.search_copy.failed",
      warming: !ask,
      reason,
      elapsed_ms: Date.now() - startedAt,
    }),
  );
  return null;
}

export async function getCachedRecentBrowseIndex({
  refresh = false,
}: { refresh?: boolean } = {}): Promise<RecentBrowseIndex | null> {
  // The production warmer needs the new manifest before the first visitor
  // to Newest. Keep serving the existing copy while the refresh is in flight.
  if (refresh) return sharedRecentBrowseIndexRead();
  const now = Date.now();
  if (cachedRecentBrowseIndex && cachedRecentBrowseIndex.expiresAt > now) {
    return cachedRecentBrowseIndex.index;
  }
  return sharedRecentBrowseIndexRead();
}

/** The whole index (`BrowseIndexSource`): only where it is allowed to load. */
export async function getCachedBrowseIndex(): Promise<BrowseIndexSource | null> {
  // On the placed server only the compact copy may load (about 25 MB);
  // getCachedBrowsePage sends anything else to the local server first.
  if (manifestOnly()) {
    const recent = cachedRecentBrowseIndex?.index;
    if (!recent || !browseIndexHasCompactCopy(recent)) {
      console.error(JSON.stringify({ event: "browse.full_index_refused" }));
      throw new Error(
        "The JSON browse index is never read on the placed server.",
      );
    }
  }
  const now = Date.now();

  if (cachedBrowseIndex && cachedBrowseIndex.expiresAt > now) {
    return cachedBrowseIndex.source;
  }

  return sharedBrowseIndexRead();
}

/**
 * How many diagrams the index lists, from the small manifest. robots.txt
 * counts sitemap pages with it: reading the whole index for that put about
 * 170,000 entries in the placed server's memory on every refresh of the
 * file, and got the server killed for memory several times an hour.
 */
export async function getCachedBrowseIndexTotal(): Promise<number | null> {
  return (await getCachedRecentBrowseIndex())?.total ?? null;
}

export async function getCachedBrowsePage(
  askedQuery: BrowseQuery,
): Promise<BrowsePageResult | null> {
  // The default order is the current hour's draw unless the visitor is
  // paging through an earlier one (`relevanceRotation`).
  const query: BrowseQuery = {
    ...askedQuery,
    rotation: askedQuery.rotation ?? relevanceRotation(),
  };
  const normalizedQuery = normalizeBrowseQuery(query);
  const requestedStart = (normalizedQuery.page - 1) * BROWSE_PAGE_SIZE;
  // The plain list's first pages, in the default order, newest or
  // most-starred, come from the small manifest; anything else reads the
  // whole index.
  const fromManifest =
    normalizedQuery.sort === "recent_desc"
      ? RECENT_BROWSE_INDEX_SIZE
      : normalizedQuery.sort === "stars_desc"
        ? STARRED_BROWSE_INDEX_SIZE
        : normalizedQuery.sort === "relevance"
          ? RELEVANT_BROWSE_INDEX_SIZE
          : 0;
  if (
    !normalizedQuery.q &&
    normalizedQuery.minStars === 0 &&
    requestedStart < fromManifest
  ) {
    const recentIndex = await getCachedRecentBrowseIndex();
    if (recentIndex) {
      const recentPage = getBrowsePageFromRecentIndex(recentIndex, query);
      if (recentPage) {
        return recentPage;
      }
    }
  }

  // The shared copy, unless this instance holds a current one of its own.
  if (!cachedBrowseIndex || cachedBrowseIndex.expiresAt <= Date.now()) {
    const page = (await askSearchCopy({
      query,
      // Never from before this instance was told the index changed.
      maxAgeMs: Math.min(BROWSE_INDEX_MAX_AGE_MS, Date.now() - revalidatedAt),
    })) as BrowsePageResult | null;
    if (page) return page;
  }

  // Its own read, on the placed server, is of the compact copy only (about
  // 25 MB); without one in storage yet it never reads the JSON snapshot
  // (about 100 MB parsed) and the local server answers instead.
  if (manifestOnly()) {
    const recent = await getCachedRecentBrowseIndex();
    if (!recent || !browseIndexHasCompactCopy(recent))
      return browsePageFromLocalServer(normalizedQuery);
  }

  const source = await getCachedBrowseIndex();
  if (!source) {
    return null;
  }
  if (!Array.isArray(source)) {
    return getBrowsePageFromCompactIndex(source, query);
  }

  const preparedIndex =
    cachedBrowseIndex?.source === source
      ? cachedBrowseIndex.preparedIndex
      : prepareBrowseIndex(source, "recent_desc");
  return preparedIndex
    ? getBrowsePageFromPreparedIndex(preparedIndex, query)
    : null;
}

/**
 * Keeps the compact copy of the whole index loaded, so a search never waits
 * for it (the one-minute warm-up): the shared copy, or this instance's own
 * when that one cannot. Only where it is already in storage; never the JSON
 * snapshot. Returns whether it is loaded.
 */
export async function warmBrowseSearchIndex(): Promise<boolean> {
  if (await askSearchCopy(null)) return true;
  const recent = await getCachedRecentBrowseIndex();
  if (!recent || !browseIndexHasCompactCopy(recent)) return false;
  return Boolean(await getCachedBrowseIndex());
}

export function revalidateBrowseIndexCache() {
  browseIndexCacheGeneration += 1;
  revalidatedAt = Date.now();
  cachedBrowseIndex = null;
  sharedBrowseIndexRead.forget();
  cachedRecentBrowseIndex = null;
  sharedRecentBrowseIndexRead.forget();
}
