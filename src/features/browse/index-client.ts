"use client";

import { readSiteData } from "~/lib/read-site-data";
import {
  buildBrowseSearchParams,
  normalizeBrowseQuery,
  relevanceRotation,
  type BrowsePageResult,
  type BrowseQuery,
} from "./catalog";

interface CachedBrowsePage {
  expiresAt: number;
  page: BrowsePageResult | null;
}

interface PendingBrowsePage {
  controller: AbortController;
  promise: Promise<BrowsePageResult | null>;
  settled: boolean;
  waiters: number;
}

const browsePageCache = new Map<string, CachedBrowsePage>();
const browsePagePromises = new Map<string, PendingBrowsePage>();
const MAX_CACHED_BROWSE_PAGES = 100;
const BROWSE_PAGE_CACHE_TTL_MS = 5 * 60 * 1000;
const MISSING_BROWSE_PAGE_CACHE_TTL_MS = 30 * 1000;

function getCachedBrowsePage(url: string) {
  const cachedPage = browsePageCache.get(url);
  browsePageCache.delete(url);
  if (!cachedPage || cachedPage.expiresAt <= Date.now()) {
    return undefined;
  }
  browsePageCache.set(url, cachedPage);
  return cachedPage.page;
}

function cacheBrowsePage(url: string, page: BrowsePageResult | null) {
  browsePageCache.delete(url);
  browsePageCache.set(url, {
    page,
    expiresAt:
      Date.now() +
      (page ? BROWSE_PAGE_CACHE_TTL_MS : MISSING_BROWSE_PAGE_CACHE_TTL_MS),
  });

  while (browsePageCache.size > MAX_CACHED_BROWSE_PAGES) {
    const oldestUrl = browsePageCache.keys().next().value;
    if (oldestUrl === undefined) {
      break;
    }
    browsePageCache.delete(oldestUrl);
  }
}

/**
 * The hour's draw of the Relevance order this visit opened on (the server's,
 * from the first page it listed), so paging on keeps one order: a new draw
 * every hour would repeat and skip listings between pages. A visit kept open
 * for a day starts again on the current hour.
 */
let visitRotation: number | null = null;
const VISIT_ROTATION_KEPT = 24;

function keepVisitRotation(page: BrowsePageResult | null) {
  if (page?.rotation !== undefined && visitRotation === null) {
    visitRotation = page.rotation;
  }
}

function rotationForRequest(): number {
  const current = relevanceRotation();
  if (visitRotation === null || current - visitRotation > VISIT_ROTATION_KEPT) {
    visitRotation = null;
    return current;
  }
  return visitRotation;
}

export function getBrowsePageUrl(query: BrowseQuery) {
  const normalizedQuery = normalizeBrowseQuery(query);
  const params = buildBrowseSearchParams({
    q: normalizedQuery.q,
    sort: normalizedQuery.sort,
    minStars: normalizedQuery.minStars,
    page: normalizedQuery.page,
  });
  // Unsearched Relevance pages name their hour's draw, so a page cached at
  // the edge in one hour is never answered for another.
  if (normalizedQuery.sort === "relevance" && !normalizedQuery.q) {
    params.set(
      "rotation",
      String(normalizedQuery.rotation ?? rotationForRequest()),
    );
  }
  const queryString = params.toString();
  return queryString ? `/api/browse-index?${queryString}` : "/api/browse-index";
}

/** Synchronously reads a fresh cached browse page, or undefined on a miss. */
export function peekCachedBrowsePage(
  query: BrowseQuery,
): BrowsePageResult | null | undefined {
  return getCachedBrowsePage(getBrowsePageUrl(query));
}

/** An explicit retry needn't wait for a cached 404 to expire. */
export function forgetMissingBrowsePage(query: BrowseQuery) {
  const url = getBrowsePageUrl(query);
  if (browsePageCache.get(url)?.page === null) browsePageCache.delete(url);
}

/** Seeds the client cache with a page already rendered on the server. */
export function seedBrowsePageCache(
  query: BrowseQuery,
  page: BrowsePageResult,
) {
  if (page.rotation !== undefined) visitRotation = page.rotation;
  const url = getBrowsePageUrl(query);
  if (getCachedBrowsePage(url) === undefined) {
    cacheBrowsePage(url, page);
  }
}

/** Warms the client cache for an upcoming page or sort without throwing. */
export function prefetchBrowsePage(query: BrowseQuery) {
  const url = getBrowsePageUrl(query);
  if (getCachedBrowsePage(url) !== undefined || browsePagePromises.has(url)) {
    return;
  }
  loadBrowsePage(query).catch(() => {
    // The real navigation runs its own request and handles errors.
  });
}

async function fetchBrowsePage(
  query: BrowseQuery,
  signal: AbortSignal,
): Promise<BrowsePageResult | null> {
  return readSiteData(
    getBrowsePageUrl(query),
    async (response) => {
      if (response.status === 404) {
        return null;
      }

      if (!response.ok) {
        throw new Error(`Failed to load browse index (${response.status}).`);
      }

      return (await response.json()) as BrowsePageResult;
    },
    { credentials: "omit", signal },
  );
}

function waitForBrowsePage(
  pending: PendingBrowsePage,
  signal?: AbortSignal,
): Promise<BrowsePageResult | null> {
  if (signal?.aborted) {
    return Promise.reject(
      new DOMException("The request was aborted.", "AbortError"),
    );
  }

  pending.waiters += 1;
  return new Promise<BrowsePageResult | null>((resolve, reject) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", handleAbort);
      pending.waiters = Math.max(0, pending.waiters - 1);
      if (!pending.settled && pending.waiters === 0) {
        pending.controller.abort();
      }
    };
    const handleAbort = () => {
      finish();
      reject(new DOMException("The request was aborted.", "AbortError"));
    };

    signal?.addEventListener("abort", handleAbort, { once: true });
    pending.promise.then(
      (value) => {
        finish();
        resolve(value);
      },
      (error: unknown) => {
        finish();
        reject(error);
      },
    );
  });
}

export async function loadBrowsePage(
  query: BrowseQuery,
  signal?: AbortSignal,
): Promise<BrowsePageResult | null> {
  const url = getBrowsePageUrl(query);
  const cachedPage = getCachedBrowsePage(url);
  if (cachedPage !== undefined) {
    return cachedPage;
  }

  const pendingPage = browsePagePromises.get(url);
  // A new search may arrive before the cancelled request has settled.
  if (pendingPage && !pendingPage.controller.signal.aborted) {
    return waitForBrowsePage(pendingPage, signal);
  }

  const controller = new AbortController();
  const pending: PendingBrowsePage = {
    controller,
    promise: Promise.resolve(null),
    settled: false,
    waiters: 0,
  };
  const promise = fetchBrowsePage(query, controller.signal)
    .then((result) => {
      controller.signal.throwIfAborted();
      keepVisitRotation(result);
      cacheBrowsePage(url, result);
      return result;
    })
    .finally(() => {
      pending.settled = true;
      if (browsePagePromises.get(url) === pending) {
        browsePagePromises.delete(url);
      }
    });

  pending.promise = promise;
  browsePagePromises.set(url, pending);

  return waitForBrowsePage(pending, signal);
}

export function clearBrowsePageCacheForTest() {
  visitRotation = null;
  browsePageCache.clear();
  for (const pending of browsePagePromises.values()) {
    pending.controller.abort();
  }
  browsePagePromises.clear();
}
