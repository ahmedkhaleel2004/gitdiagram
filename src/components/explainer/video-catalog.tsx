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
import type { VideoPage } from "~/features/explainer/catalog-types";
import styles from "~/components/browse-catalog.module.css";

type VideoQuery = BrowseCatalogState;

const SEARCH_DEBOUNCE_MS = 150;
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
  const settledSearch = useRef("");
  const topRef = useRef<HTMLDivElement>(null);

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
    const timer = window.setTimeout(() => {
      settledSearch.current = query.q;
      loadVideoPage(key, controller.signal)
        .then((page) => {
          pages.current.set(key, page);
          setLoaded({ key, page });
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, query.q]);

  if (!initial.total) return <VideoGrid cards={[]} />;

  // What to show: this query's page once it is here, else the last one.
  const result = !key ? initial : (loaded?.page ?? initial);
  const loading = Boolean(key) && loaded?.key !== key && !error;

  const updateQuery = (
    patch: Partial<VideoQuery>,
    historyMode: "push" | "replace",
  ) => {
    const nextQuery = { ...query, ...patch };
    // Unpicked, the order is the default: most-starred first (a search then
    // puts the closest names first).
    if (!nextQuery.sortChosen) nextQuery.sort = DEFAULT_BROWSE_SORT;
    setQuery(nextQuery);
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

  // A search in its default order: the closest names lead the page.
  const cards =
    !query.sortChosen && result.q && result.sort === "stars_desc"
      ? rankByName(result.cards, result.q, (card) => ({
          username: card.owner,
          repo: card.repo,
        }))
      : result.cards;

  return (
    <div ref={topRef} aria-busy={loading}>
      <BrowseCatalogControls
        minStars={query.minStars}
        onMinStarsChange={(value) =>
          updateQuery({ minStars: value, page: 1 }, "replace")
        }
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
              of <strong>{totalCountFormatter.format(result.total)}</strong>{" "}
              videos
            </span>
            {loading ? <span className={styles.updating}>Loading…</span> : null}
            <BrowseSortSwitch
              onSortChange={handleSortChange}
              searching={query.q.trim() !== ""}
              sort={query.sort}
            />
          </p>
          <VideoGrid cards={cards} />
          <BrowseCatalogPagination
            onPageChange={handlePageChange}
            page={result.page}
            totalPages={result.totalPages}
          />
        </>
      )}
    </div>
  );
}
