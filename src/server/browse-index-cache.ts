import {
  BROWSE_PAGE_SIZE,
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
import { sharedRead } from "~/server/shared-read";
import {
  readBrowseIndex,
  type BrowseIndexSource,
  readRecentBrowseIndex,
  RECENT_BROWSE_INDEX_SIZE,
  RELEVANT_BROWSE_INDEX_SIZE,
  STARRED_BROWSE_INDEX_SIZE,
} from "~/server/storage/browse-diagrams";

const BROWSE_CACHE_REVALIDATE_SECONDS = 5 * 60;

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
        expiresAt: Date.now() + BROWSE_CACHE_REVALIDATE_SECONDS * 1000,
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
      const defaultExpiresAt =
        Date.now() + BROWSE_CACHE_REVALIDATE_SECONDS * 1000;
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

export async function getCachedRecentBrowseIndex(): Promise<RecentBrowseIndex | null> {
  const now = Date.now();
  if (cachedRecentBrowseIndex && cachedRecentBrowseIndex.expiresAt > now) {
    return cachedRecentBrowseIndex.index;
  }
  return sharedRecentBrowseIndexRead();
}

/** The whole index (`BrowseIndexSource`): only where it is allowed to load. */
export async function getCachedBrowseIndex(): Promise<BrowseIndexSource | null> {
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

export function revalidateBrowseIndexCache() {
  browseIndexCacheGeneration += 1;
  cachedBrowseIndex = null;
  sharedBrowseIndexRead.forget();
  cachedRecentBrowseIndex = null;
  sharedRecentBrowseIndexRead.forget();
}
