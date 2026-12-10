"use client";

import { useEffect, useRef, useState } from "react";

import {
  BrowseCatalogControls,
  BrowseSortSwitch,
} from "~/components/browse-catalog-controls";
import { BrowseCatalogPagination } from "~/components/browse-catalog-pagination";
import {
  browseStateFromQuery,
  browseStateFromSearchParams,
  buildBrowseStateHref,
  type BrowseCatalogState,
} from "~/components/browse-catalog-shared";
import { VideoGrid } from "~/components/explainer/video-grid";
import {
  buildBrowseSearchParams,
  DEFAULT_BROWSE_SORT,
  rankByName,
} from "~/features/browse/catalog";
import type { BrowseSort } from "~/features/browse/catalog";
import { useOldNames } from "~/features/browse/old-names";
import { foldRenames, type FoldedItem } from "~/features/browse/renames";
import type { VideoCard, VideoPage } from "~/features/explainer/catalog-types";
import { isAliasOf, isFeaturable } from "~/features/explainer/video-names";
import styles from "~/components/browse-catalog.module.css";

type VideoQuery = BrowseCatalogState;

const SEARCH_DEBOUNCE_MS = 150;

/** The gallery's default first page (it leaves out what is never featured). */
const featuredOnly = (state: BrowseCatalogState) =>
  !state.q.trim() &&
  state.page === 1 &&
  !state.sortChosen &&
  state.minStars === 0;
const totalCountFormatter = new Intl.NumberFormat("en");

function readUrlQuery() {
  return browseStateFromSearchParams(
    new URLSearchParams(window.location.search),
  );
}

/** The query's search parameters: its URL on /videos and the API alike. */
const queryKey = (query: VideoQuery) =>
  buildBrowseSearchParams({ ...query, q: query.q.trim() }).toString();

async function loadVideoPage(
  key: string,
  signal: AbortSignal,
): Promise<VideoPage> {
  const response = await fetch(
    key ? `/api/video/catalog?${key}` : "/api/video/catalog",
    { credentials: "omit", signal },
  );
  if (!response.ok) throw new Error("The videos could not be loaded.");
  return (await response.json()) as VideoPage;
}

const nameOf = (card: VideoCard) => ({ username: card.owner, repo: card.repo });

/** The names in `cards` that have a double (an old or new name) beside them. */
function doubledNames(cards: readonly VideoCard[]) {
  return cards
    .filter((card, index) =>
      cards.some((other, at) => at !== index && isAliasOf(card, other)),
    )
    .map(nameOf);
}

/**
 * The cards a page shows: one per repository (an old name folds into the
 * current one), and on the gallery's default first page nothing that is
 * never featured (piracy tools; the same list the reels keep out of their
 * opening). Room left that way is filled from the next page when it is
 * here, and what the previous page took from this one is not shown again.
 */
export function pageCards({
  previous,
  current,
  next,
  isOldName,
  featuredOnly,
  previousFeaturedOnly = false,
  pageSize,
}: {
  previous?: readonly VideoCard[];
  current: readonly VideoCard[];
  next?: readonly VideoCard[];
  isOldName: (card: VideoCard) => boolean | undefined;
  featuredOnly: boolean;
  previousFeaturedOnly?: boolean;
  pageSize: number;
}): FoldedItem<VideoCard>[] {
  const clean = (cards: readonly VideoCard[], featured: boolean) =>
    foldRenames(cards, {
      nameOf,
      sameRepository: isAliasOf,
      isOldName,
    }).filter(({ item }) => !featured || isFeaturable(item));
  const topUp = (own: FoldedItem<VideoCard>[], from: FoldedItem<VideoCard>[]) =>
    from
      .filter(({ item }) => !own.some((kept) => isAliasOf(kept.item, item)))
      .slice(0, Math.max(0, pageSize - own.length));

  let mine = current;
  if (previous) {
    const before = clean(previous, previousFeaturedOnly);
    if (before.length < pageSize) {
      const taken = topUp(before, clean(current, false)).map(
        ({ item }) => item,
      );
      mine = current.filter((card) => !taken.includes(card));
    }
  }
  const own = clean(mine, featuredOnly);
  return next && own.length < pageSize
    ? [...own, ...topUp(own, clean(next, false))]
    : own;
}

/**
 * The /videos gallery with the same search, sort and star filter as /browse.
 * The page arrives with its first page of videos; every other page is asked
 * for from the server, so the browser never holds the whole catalog.
 */
export function VideoCatalog({ initial }: { initial: VideoPage }) {
  const [query, setQuery] = useState<VideoQuery>(() =>
    browseStateFromQuery({}),
  );
  const [loaded, setLoaded] = useState<{ key: string; page: VideoPage } | null>(
    null,
  );
  const [error, setError] = useState(false);
  const pages = useRef(new Map<string, VideoPage>());
  const inFlightPages = useRef(new Map<string, Promise<VideoPage>>());
  // The same pages, for drawing: a page's neighbours fill and trim it.
  const [pageCache, setPageCache] = useState<Record<string, VideoPage>>({});
  const settledSearch = useRef("");
  const topRef = useRef<HTMLDivElement>(null);

  const fetchCachedVideoPage = (
    targetKey: string,
    signal?: AbortSignal,
  ): Promise<VideoPage> => {
    const known = pages.current.get(targetKey);
    if (known) return Promise.resolve(known);
    const pending = inFlightPages.current.get(targetKey);
    if (pending) return pending;
    const request = loadVideoPage(
      targetKey,
      signal ?? new AbortController().signal,
    )
      .then((page) => {
        pages.current.set(targetKey, page);
        setPageCache((cache) => ({ ...cache, [targetKey]: page }));
        return page;
      })
      .finally(() => {
        if (inFlightPages.current.get(targetKey) === request) {
          inFlightPages.current.delete(targetKey);
        }
      });
    inFlightPages.current.set(targetKey, request);
    return request;
  };

  const prefetchVideoQuery = (target: VideoQuery) => {
    const targetKey = queryKey(target);
    if (
      !targetKey ||
      pages.current.has(targetKey) ||
      inFlightPages.current.has(targetKey)
    ) {
      return;
    }
    fetchCachedVideoPage(targetKey).catch(() => undefined);
  };

  // The page is statically rendered, so the URL is read after hydration.
  useEffect(() => {
    if (window.location.search) setQuery(readUrlQuery());
    const handlePopState = () => setQuery(readUrlQuery());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const key = queryKey(query);
  useEffect(() => {
    setError(false);
    // The first page came with the page itself.
    if (!key) return;
    const known = pages.current.get(key);
    if (known) {
      setLoaded({ key, page: known });
      return;
    }
    const controller = new AbortController();
    // Typing a search waits for a pause; paging and filters go at once.
    const delay = query.q === settledSearch.current ? 0 : SEARCH_DEBOUNCE_MS;
    const run = () => {
      settledSearch.current = query.q;
      const pending = inFlightPages.current.get(key);
      const promise = pending
        ? pending
        : loadVideoPage(key, controller.signal).then((page) => {
            pages.current.set(key, page);
            setPageCache((cache) => ({ ...cache, [key]: page }));
            return page;
          });
      promise
        .then((page) => {
          if (!controller.signal.aborted) setLoaded({ key, page });
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    };
    const timer = window.setTimeout(run, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, query.q]);

  // What to show: this query's page once it is here, else the last one.
  const result = !key ? initial : (loaded?.page ?? initial);
  const loading = Boolean(key) && loaded?.key !== key && !error;

  // A search in its default order: the closest names lead the page.
  const ranked = (page: VideoPage) =>
    !query.sortChosen && page.q && page.sort === DEFAULT_BROWSE_SORT
      ? rankByName(page.cards, page.q, nameOf)
      : page.cards;
  const neighbour = (offset: number): VideoQuery => ({
    ...query,
    page: query.page + offset,
  });
  const cached = (state: VideoQuery) => {
    const stateKey = queryKey(state);
    return stateKey ? pageCache[stateKey] : initial;
  };
  const current =
    result.page === query.page &&
    result.q === query.q.trim() &&
    result.sort === query.sort &&
    result.minStars === query.minStars;
  const previousPage =
    current && query.page > 1 ? cached(neighbour(-1)) : undefined;
  const nextKey = queryKey(neighbour(1));
  const nextPage =
    current && result.page < result.totalPages ? pageCache[nextKey] : undefined;
  const featured = featuredOnly(query);
  const currentCards = ranked(result);
  // A page that loses a card (a double, a tool never featured) borrows from
  // the next one, asked for once.
  const needsNext =
    current &&
    !error &&
    result.page < result.totalPages &&
    (doubledNames(currentCards).length > 0 ||
      (featured && !currentCards.every(isFeaturable)));
  const isOldName = useOldNames(
    doubledNames([
      ...(previousPage?.cards ?? []),
      ...currentCards,
      ...(nextPage?.cards ?? []),
    ]),
  );

  useEffect(() => {
    if (!needsNext || pages.current.has(nextKey)) return;
    const controller = new AbortController();
    loadVideoPage(nextKey, controller.signal)
      .then((page) => {
        pages.current.set(nextKey, page);
        setPageCache((cache) => ({ ...cache, [nextKey]: page }));
      })
      // Without it the page shows a card or two fewer.
      .catch(() => undefined);
    return () => controller.abort();
  }, [needsNext, nextKey]);

  if (!initial.total) return <VideoGrid cards={[]} />;

  const updateQuery = (
    patch: Partial<VideoQuery>,
    historyMode: "push" | "replace",
  ) => {
    const nextQuery = { ...query, ...patch };
    // Unpicked, the order is the default, Relevance (a search then puts the
    // closest names first).
    if (!nextQuery.sortChosen) nextQuery.sort = DEFAULT_BROWSE_SORT;
    setQuery(nextQuery);
    if (nextQuery.q === settledSearch.current) {
      const nextKey = queryKey(nextQuery);
      const known = nextKey ? pages.current.get(nextKey) : undefined;
      if (known) {
        setError(false);
        setLoaded({ key: nextKey, page: known });
      }
    }
    const href = buildBrowseStateHref(nextQuery, "/videos");
    if (historyMode === "push") window.history.pushState(null, "", href);
    else window.history.replaceState(null, "", href);
  };

  const handleSortChange = (value: BrowseSort | null) =>
    updateQuery(
      value === null
        ? { page: 1, sortChosen: false }
        : { page: 1, sort: value, sortChosen: true },
      "replace",
    );

  const handlePageChange = (nextPage: number) => {
    updateQuery({ page: nextPage }, "push");
    const top = topRef.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) window.scrollTo({ top: window.scrollY + top - 16 });
  };

  const showingStart =
    result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const showingEnd = Math.min(result.total, result.page * result.pageSize);

  const shown = pageCards({
    previous: previousPage ? ranked(previousPage) : undefined,
    current: currentCards,
    next: nextPage ? ranked(nextPage) : undefined,
    isOldName: (card) => isOldName(nameOf(card)),
    featuredOnly: featured,
    previousFeaturedOnly: featuredOnly(neighbour(-1)),
    pageSize: result.pageSize,
  });

  const handlePrefetchCommonSorts = () => {
    if (query.q.trim() !== "" || query.minStars !== 0) return;
    for (const candidate of [
      "relevance",
      "stars_desc",
      "recent_desc",
    ] as const) {
      if (candidate !== query.sort) {
        prefetchVideoQuery({
          ...query,
          page: 1,
          sort: candidate,
          sortChosen: true,
        });
      }
    }
  };

  return (
    <div ref={topRef} aria-busy={loading}>
      <BrowseCatalogControls
        minStars={query.minStars}
        onMinStarsChange={(value) =>
          updateQuery({ minStars: value, page: 1 }, "replace")
        }
        onPrefetchSorts={handlePrefetchCommonSorts}
        onSearchChange={(value) =>
          updateQuery({ page: 1, q: value }, "replace")
        }
        onSortChange={handleSortChange}
        searchInput={query.q}
        sort={query.sort}
        sortChosen={query.sortChosen}
      />

      {error ? (
        <div
          role="alert"
          className={`e6-pocket ${styles.notice} ${styles.afterControls}`}
        >
          <h2 className={`e6-display ${styles.noticeTitle}`}>
            The videos could not be loaded
          </h2>
          <p className={styles.noticeText}>Try again in a moment.</p>
        </div>
      ) : !loading && result.total === 0 ? (
        <div className={`e6-pocket ${styles.notice} ${styles.afterControls}`}>
          <h2 className={`e6-display ${styles.noticeTitle}`}>
            No videos match these filters
          </h2>
          <p className={styles.noticeText}>
            Try a broader search or lower the minimum star filter.
          </p>
          <button
            type="button"
            className={`e6-key-quiet ${styles.noticeKey}`}
            onClick={() =>
              updateQuery({ minStars: 0, page: 1, q: "" }, "replace")
            }
          >
            Clear the search and filters
          </button>
        </div>
      ) : (
        <>
          <p className={styles.count}>
            <span>
              <strong>
                {showingStart}–{showingEnd}
              </strong>{" "}
              of <strong>{totalCountFormatter.format(result.total)}</strong>
              <span className={styles.countNoun}> videos</span>
            </span>
            {loading ? <span className={styles.updating}>Loading…</span> : null}
            <BrowseSortSwitch
              onPrefetchSort={(targetSort) =>
                prefetchVideoQuery({
                  ...query,
                  page: 1,
                  sort: targetSort,
                  sortChosen: true,
                })
              }
              onSortChange={handleSortChange}
              searching={query.q.trim() !== ""}
              sort={query.sort}
              sortChosen={query.sortChosen}
            />
          </p>
          <VideoGrid cards={shown} />
          <BrowseCatalogPagination
            onPageChange={handlePageChange}
            onPrefetchPage={(nextPage) =>
              prefetchVideoQuery({ ...query, page: nextPage })
            }
            page={result.page}
            totalPages={result.totalPages}
          />
        </>
      )}
    </div>
  );
}
