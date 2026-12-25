"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { IntentLink, usePrefetchPage } from "~/components/intent-link";
import { DEFAULT_BROWSE_SORT, rankByName } from "~/features/browse/catalog";
import { parseGitHubRepoUrl } from "~/features/diagram/github-url";
import type {
  BrowsePageResult,
  BrowseQuery,
  BrowseSort,
} from "~/features/browse/catalog";
import {
  getBrowsePageUrl,
  loadBrowsePage,
  peekCachedBrowsePage,
  prefetchBrowsePage,
  seedBrowsePageCache,
} from "~/features/browse/index-client";
import {
  BrowseCatalogControls,
  BrowseSortSwitch,
} from "~/components/browse-catalog-controls";
import { BrowseCatalogLoadingState } from "~/components/browse-catalog-loading-state";
import { warmRepositoryCode } from "~/components/generation/warm-repository-code";
import { BrowseCatalogResults } from "~/components/browse-catalog-results";
import {
  browseStateFromQuery,
  browseStateFromSearchParams,
  buildBrowseStateHref,
  isHistoryTraversalNavigation,
  persistBrowseState,
  readPersistedBrowseState,
  syncBrowseUrl,
} from "~/components/browse-catalog-shared";
import { useBrowseHoverPreview } from "~/hooks/use-browse-hover-preview";
import styles from "./browse-catalog.module.css";

interface BrowseCatalogProps {
  initialResult?: BrowsePageResult;
  initialPreviewDiagrams?: Record<string, string>;
  initialQuery: BrowseQuery;
}

const SLOW_RESULTS_INDICATOR_DELAY_MS = 5000;
const SEARCH_DEBOUNCE_MS = 150;

interface BrowseLoadState {
  error: string | null;
  isLoaded: boolean;
  result: BrowsePageResult | null;
  showSlowIndicator: boolean;
}

export function BrowseCatalog({
  initialResult,
  initialPreviewDiagrams,
  initialQuery,
}: BrowseCatalogProps) {
  const normalizedInitialQuery = browseStateFromQuery(initialQuery);
  const [loadState, setLoadState] = useState<BrowseLoadState>({
    error: null,
    isLoaded: Boolean(initialResult),
    result: initialResult ?? null,
    showSlowIndicator: false,
  });
  const [isQueryReady, setIsQueryReady] = useState(false);
  const [query, setQuery] = useState(normalizedInitialQuery);
  // Bumped by Retry: runs the same request again.
  const [attempt, setAttempt] = useState(0);
  const {
    error: loadError,
    isLoaded,
    result,
    showSlowIndicator: showSlowResultsIndicator,
  } = loadState;
  const { q: searchInput, sort, sortChosen, minStars, page } = query;
  const activeRequestId = useRef(0);
  const settledSearchRef = useRef(normalizedInitialQuery.q);
  const loadedQueryKeyRef = useRef<string | null>(
    initialResult ? getBrowsePageUrl(normalizedInitialQuery) : null,
  );
  useEffect(() => {
    if (initialResult) {
      seedBrowsePageCache(initialQuery, initialResult);
    }
  }, [initialQuery, initialResult]);
  // Every listing opens a diagram: have its page's code ready by then.
  const prefetchPage = usePrefetchPage();
  useEffect(() => warmRepositoryCode(prefetchPage), [prefetchPage]);
  const {
    closeHoverPreview,
    desktopHoverEnabled,
    handleRepoHoverEnd,
    handleRepoHoverStart,
    hoverPreview,
    hoverPreviewDiagram,
    hoverPreviewStatus,
  } = useBrowseHoverPreview({
    initialPreviewDiagrams,
  });
  /** The count line above the listings, where paging lands. */
  const resultsStartRef = useRef<HTMLParagraphElement | null>(null);
  const pageTurnPendingRef = useRef(false);

  // A preview belongs to the listing it was opened on: any new search, sort,
  // filter, page or result closes it before the new rows accept a hover.
  useLayoutEffect(() => {
    closeHoverPreview();
  }, [closeHoverPreview, minStars, page, result, searchInput, sort]);

  // After Previous or Next, bring the new page's first listings into view
  // and put focus there, not on the key at the bottom of the old page.
  useEffect(() => {
    if (!pageTurnPendingRef.current || !isLoaded || !result) return;
    pageTurnPendingRef.current = false;
    const start = resultsStartRef.current;
    if (!start) return;
    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    start.focus({ preventScroll: true });
    start.scrollIntoView?.({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
  }, [isLoaded, result]);

  useEffect(() => {
    const urlState = browseStateFromSearchParams(
      new URLSearchParams(window.location.search),
    );

    if (window.location.search) {
      setQuery(urlState);
      setIsQueryReady(true);
      return;
    }

    if (!isHistoryTraversalNavigation()) {
      setIsQueryReady(true);
      return;
    }

    const restoredState = readPersistedBrowseState();
    if (!restoredState) {
      setIsQueryReady(true);
      return;
    }

    setQuery(restoredState);
    syncBrowseUrl(restoredState, "replace");
    setIsQueryReady(true);
  }, []);

  useEffect(() => {
    if (!isQueryReady) {
      return;
    }

    persistBrowseState({
      ...query,
      q: query.q.trim(),
    });
  }, [isQueryReady, query]);

  useEffect(() => {
    if (!isQueryReady) {
      return;
    }

    const requestId = activeRequestId.current + 1;
    activeRequestId.current = requestId;
    const abortController = new AbortController();
    let slowIndicatorTimeoutId: number | null = null;
    const debounceDelay =
      searchInput === settledSearchRef.current ? 0 : SEARCH_DEBOUNCE_MS;
    const runRequest = () => {
      settledSearchRef.current = searchInput;
      const requestQuery = {
        page,
        q: searchInput,
        sort,
        minStars,
      };
      const queryKey = getBrowsePageUrl(requestQuery);

      if (loadedQueryKeyRef.current === queryKey) {
        setLoadState((current) => ({
          ...current,
          error: null,
          isLoaded: true,
          showSlowIndicator: false,
        }));
        return;
      }

      const cachedResult = peekCachedBrowsePage(requestQuery);
      if (cachedResult !== undefined) {
        loadedQueryKeyRef.current = queryKey;
        setLoadState({
          error: null,
          isLoaded: true,
          result: cachedResult,
          showSlowIndicator: false,
        });
        return;
      }

      setLoadState((current) => ({
        ...current,
        // With nothing loaded yet, a failed read stays on screen (with its
        // search box) until this one settles, instead of flashing back to
        // the loading rows.
        error: current.result === null ? current.error : null,
        isLoaded: false,
        showSlowIndicator: false,
      }));

      slowIndicatorTimeoutId = window.setTimeout(() => {
        if (activeRequestId.current === requestId) {
          setLoadState((current) => ({
            ...current,
            showSlowIndicator: true,
          }));
        }
      }, SLOW_RESULTS_INDICATOR_DELAY_MS);

      loadBrowsePage(requestQuery, abortController.signal)
        .then((loadedResult) => {
          if (activeRequestId.current !== requestId) {
            return;
          }

          if (slowIndicatorTimeoutId !== null) {
            window.clearTimeout(slowIndicatorTimeoutId);
          }
          loadedQueryKeyRef.current = queryKey;
          setLoadState({
            error: null,
            isLoaded: true,
            result: loadedResult,
            showSlowIndicator: false,
          });
        })
        .catch((error: unknown) => {
          if (
            activeRequestId.current !== requestId ||
            (error instanceof DOMException && error.name === "AbortError")
          ) {
            return;
          }

          if (slowIndicatorTimeoutId !== null) {
            window.clearTimeout(slowIndicatorTimeoutId);
          }
          setLoadState((current) => ({
            ...current,
            error:
              error instanceof Error
                ? error.message
                : "Failed to load browse index.",
            isLoaded: true,
            showSlowIndicator: false,
          }));
        });
    };

    const requestTimeoutId =
      debounceDelay > 0 ? window.setTimeout(runRequest, debounceDelay) : null;
    if (requestTimeoutId === null) {
      runRequest();
    }

    return () => {
      if (requestTimeoutId !== null) {
        window.clearTimeout(requestTimeoutId);
      }
      if (slowIndicatorTimeoutId !== null) {
        window.clearTimeout(slowIndicatorTimeoutId);
      }
      abortController.abort();
    };
  }, [attempt, isQueryReady, minStars, page, searchInput, sort]);

  useEffect(() => {
    const handlePopState = () => {
      const nextState = browseStateFromSearchParams(
        new URLSearchParams(window.location.search),
      );

      setQuery(nextState);
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  const updateQuery = (
    patch: Partial<typeof query>,
    historyMode: "push" | "replace",
  ) => {
    const nextQuery = {
      ...query,
      ...patch,
    };
    // Unpicked, the order is the default, Relevance (a search then puts the
    // closest names first).
    if (!nextQuery.sortChosen) nextQuery.sort = DEFAULT_BROWSE_SORT;
    setQuery(nextQuery);
    syncBrowseUrl(
      {
        ...nextQuery,
        q: nextQuery.q.trim(),
      },
      historyMode,
    );
    // Apply a cached page/sort in the same React batch instead of waiting for
    // the post-paint effect (one render instead of two).
    if (nextQuery.q === settledSearchRef.current) {
      const requestQuery = {
        page: nextQuery.page,
        q: nextQuery.q,
        sort: nextQuery.sort,
        minStars: nextQuery.minStars,
      };
      const cachedResult = peekCachedBrowsePage(requestQuery);
      if (cachedResult !== undefined) {
        activeRequestId.current += 1;
        loadedQueryKeyRef.current = getBrowsePageUrl(requestQuery);
        setLoadState({
          error: null,
          isLoaded: true,
          result: cachedResult,
          showSlowIndicator: false,
        });
      }
    }
  };

  const handleSearchChange = (value: string) => {
    updateQuery({ page: 1, q: value }, "replace");
  };

  /** A picked order, or null for the default (best matches for a search). */
  const handleSortChange = (value: BrowseSort | null) => {
    updateQuery(
      value === null
        ? { page: 1, sortChosen: false }
        : { page: 1, sort: value, sortChosen: true },
      "replace",
    );
  };

  const handleMinStarsChange = (value: number) => {
    updateQuery({ minStars: value, page: 1 }, "replace");
  };

  const handlePageChange = (nextPage: number) => {
    pageTurnPendingRef.current = true;
    updateQuery({ page: nextPage }, "push");
  };

  const handlePrefetchPage = (nextPage: number) => {
    prefetchBrowsePage({
      page: nextPage,
      q: searchInput,
      sort,
      minStars,
    });
  };

  const handlePrefetchSort = (targetSort: BrowseSort) => {
    if (targetSort === sort) return;
    prefetchBrowsePage({
      page: 1,
      q: searchInput,
      sort: targetSort,
      minStars,
    });
  };

  // On desktop hover/focus of the Sort select, warm the two other manifest-backed
  // orders when no search or star filter is active (tiny edge-cached payloads).
  const handlePrefetchCommonSorts = () => {
    if (searchInput.trim() !== "" || minStars !== 0) return;
    for (const candidate of [
      "relevance",
      "stars_desc",
      "recent_desc",
    ] as const) {
      if (candidate !== sort) {
        prefetchBrowsePage({ page: 1, q: "", sort: candidate, minStars: 0 });
      }
    }
  };

  const controls = (
    <BrowseCatalogControls
      minStars={minStars}
      onMinStarsChange={handleMinStarsChange}
      onPrefetchSorts={handlePrefetchCommonSorts}
      onSearchChange={handleSearchChange}
      onSortChange={handleSortChange}
      searchInput={searchInput}
      sort={sort}
      sortChosen={sortChosen}
    />
  );

  // A failed read keeps the search and filters where they were, with a key
  // to try the same read again.
  if (loadError || (isLoaded && result === null)) {
    const retrying = !isLoaded;
    return (
      // The same frame as the listings below, so the search box keeps its
      // focus and text when a retry or a new search succeeds.
      <div onFocus={closeHoverPreview}>
        {controls}
        <div
          role="alert"
          className={`e6-pocket ${styles.notice} ${styles.failed}`}
        >
          <h2 className={`e6-display ${styles.noticeTitle}`}>
            Browse index unavailable
          </h2>
          <p className={styles.noticeText}>
            {loadError
              ? "The diagrams could not be loaded. Check your connection and try again."
              : "This page reads only the hosted browse index. The index is currently unavailable in storage."}
          </p>
          {loadError && <p className={styles.noticeReason}>{loadError}</p>}
          <button
            type="button"
            className={`e6-key-quiet ${styles.noticeKey}`}
            aria-disabled={retrying || undefined}
            onClick={() => {
              if (!retrying) setAttempt((count) => count + 1);
            }}
          >
            {retrying ? "Retrying..." : "Retry"}
          </button>
        </div>
      </div>
    );
  }

  if (result === null) {
    return (
      <BrowseCatalogLoadingState
        minStars={minStars}
        onMinStarsChange={handleMinStarsChange}
        onSearchChange={handleSearchChange}
        onSortChange={handleSortChange}
        searchInput={searchInput}
        sort={sort}
        sortChosen={sortChosen}
      />
    );
  }

  const updating = showSlowResultsIndicator && !isLoaded;
  // A search that names one repository (owner/repo or a GitHub link) with
  // no star filter: nothing found means it has no diagram yet.
  const wantedRepo =
    result.q.includes("/") && result.minStars === 0
      ? parseGitHubRepoUrl(result.q)
      : null;
  // A search in its default order: the closest names lead the page.
  const shownResult =
    !sortChosen && result.q && result.sort === DEFAULT_BROWSE_SORT
      ? { ...result, items: rankByName(result.items, result.q, (item) => item) }
      : result;

  return (
    <div onFocus={closeHoverPreview}>
      {controls}

      {result.total === 0 ? (
        <>
          <p ref={resultsStartRef} tabIndex={-1} className={styles.count}>
            {updating ? (
              <span key="updating" className={styles.updating}>
                Updating results...
              </span>
            ) : (
              <span key="count">
                <strong>0</strong> public diagrams
              </span>
            )}
          </p>
          {wantedRepo ? (
            // A search for one repository that has no diagram yet: the way to
            // make one (nothing starts until the visitor acts on its page).
            <div className={`e6-pocket ${styles.notice}`}>
              <h2 className={`e6-display ${styles.noticeTitle}`}>
                No diagram of {wantedRepo.username}/{wantedRepo.repo} yet
              </h2>
              <p className={styles.noticeText}>
                Open its page to make one. It takes about a minute.
              </p>
              <div className={styles.noticeKeys}>
                <IntentLink
                  href={`/${encodeURIComponent(wantedRepo.username)}/${encodeURIComponent(wantedRepo.repo)}`}
                  className={`e6-key ${styles.noticeKey}`}
                >
                  Make a diagram for {wantedRepo.username}/{wantedRepo.repo}
                  <ArrowRight aria-hidden="true" />
                </IntentLink>
              </div>
            </div>
          ) : (
            <div className={`e6-pocket ${styles.notice}`}>
              <h2 className={`e6-display ${styles.noticeTitle}`}>
                No diagrams match these filters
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
          )}
        </>
      ) : (
        <BrowseCatalogResults
          countAside={
            <BrowseSortSwitch
              onPrefetchSort={handlePrefetchSort}
              onSortChange={handleSortChange}
              searching={searchInput.trim() !== ""}
              sort={sort}
              sortChosen={sortChosen}
            />
          }
          desktopHoverEnabled={desktopHoverEnabled}
          handlePageChange={handlePageChange}
          handleRepoHoverEnd={handleRepoHoverEnd}
          handleRepoHoverStart={handleRepoHoverStart}
          hoverPreview={hoverPreview}
          hoverPreviewDiagram={hoverPreviewDiagram}
          hoverPreviewStatus={hoverPreviewStatus}
          hrefForPage={(nextPage) =>
            buildBrowseStateHref({
              ...query,
              q: result.q,
              sort: result.sort,
              minStars: result.minStars,
              page: nextPage,
            })
          }
          onPrefetchPage={handlePrefetchPage}
          resultsStartRef={resultsStartRef}
          result={shownResult}
          updating={updating}
        />
      )}
    </div>
  );
}
