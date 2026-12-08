import {
  defaultBrowseSort,
  isBrowseSort,
  normalizeBrowseQuery,
} from "~/features/browse/catalog";
import type { BrowseQuery, BrowseSort } from "~/features/browse/catalog";

/**
 * What the catalog shows. `sort` is the order in effect; `sortChosen` says
 * whether the visitor picked it. Unpicked, the plain list is newest first
 * and a search lists the best matches (most stars, closest names first).
 */
export interface BrowseCatalogState {
  page: number;
  q: string;
  sort: BrowseSort;
  sortChosen: boolean;
  minStars: number;
}

/** A query (from the address or the server) as the catalog's state. */
export function browseStateFromQuery(query: BrowseQuery): BrowseCatalogState {
  const normalized = normalizeBrowseQuery(query);
  const sortChosen = isBrowseSort(query.sort);
  return {
    ...normalized,
    sort: sortChosen ? normalized.sort : defaultBrowseSort(normalized.q),
    sortChosen,
  };
}

export function browseStateFromSearchParams(
  params: URLSearchParams,
): BrowseCatalogState {
  return browseStateFromQuery({
    q: params.get("q"),
    sort: params.get("sort"),
    minStars: params.get("minStars"),
    page: params.get("page"),
  });
}

/**
 * The address for a state. The sort is written only when the visitor picked
 * it (and it is not the plain list's own newest-first), so a shared search
 * opens in the same order it was in.
 */
export function buildBrowseStateHref(
  state: Omit<BrowseCatalogState, "sortChosen"> & { sortChosen?: boolean },
  pathname = "/browse",
) {
  const q = state.q.trim();
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  const chosen = state.sortChosen ?? state.sort !== defaultBrowseSort(q);
  if (chosen && (q || state.sort !== "recent_desc"))
    params.set("sort", state.sort);
  if (state.minStars > 0) params.set("minStars", String(state.minStars));
  if (state.page > 1) params.set("page", String(state.page));
  const queryString = params.toString();
  return queryString ? `${pathname}?${queryString}` : pathname;
}

export type HoverPreviewStatus = "idle" | "loading" | "ready" | "error";

export interface HoverPreviewAnchor {
  left: number;
  top: number;
  /** Beside the row's name, or clear of the row below or above it. */
  placement: "beside" | "below" | "above";
}

export interface HoverPreviewState {
  /** The next row's preview, opened right after another: no entrance. */
  instant: boolean;
  /** One per row and generation, so a preview never shows another's diagram. */
  key: string;
  repoLabel: string;
  top: number;
  left: number;
  placement: HoverPreviewAnchor["placement"];
}

const starCountFormatter = new Intl.NumberFormat("en");
const generatedAtFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const generatedDateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
});
const utcMonthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const BROWSE_SESSION_STORAGE_KEY = "gitdiagram:browse-query";
export const HOVER_PREVIEW_MEDIA_QUERY =
  "(min-width: 1024px) and (hover: hover) and (pointer: fine)";
export const HOVER_PREVIEW_WIDTH_PX = 460;
const HOVER_PREVIEW_HEIGHT_PX = 340;
/** Room between the end of a repository's name and its preview. */
const HOVER_PREVIEW_GAP_PX = 40;
/** Room kept between a preview beside the name and the row's stars. */
const HOVER_PREVIEW_FACTS_GAP_PX = 16;
/** Room between the row and a preview just below or above it. */
const HOVER_PREVIEW_ROW_GAP_PX = 8;
/** A short rest before the first preview, so passing over rows shows none. */
export const HOVER_PREVIEW_OPEN_DELAY_MS = 140;
/** Once one is open, the next row's preview follows at once. */
export const HOVER_PREVIEW_WARM_MS = 400;

const MAX_CACHED_DIAGRAM_PREVIEWS = 60;
const diagramPreviewCache = new Map<string, string>();

export function getCachedDiagramPreview(key: string) {
  const diagram = diagramPreviewCache.get(key);
  if (diagram === undefined) {
    return undefined;
  }

  diagramPreviewCache.delete(key);
  diagramPreviewCache.set(key, diagram);
  return diagram;
}

export function cacheDiagramPreview(key: string, diagram: string) {
  diagramPreviewCache.delete(key);
  diagramPreviewCache.set(key, diagram);

  while (diagramPreviewCache.size > MAX_CACHED_DIAGRAM_PREVIEWS) {
    const oldestKey = diagramPreviewCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    diagramPreviewCache.delete(oldestKey);
  }
}

export function clearDiagramPreviewCacheForTest() {
  diagramPreviewCache.clear();
}

export function formatStarCount(stargazerCount: number | null) {
  return stargazerCount === null
    ? "—"
    : starCountFormatter.format(stargazerCount);
}

export function formatGeneratedAt(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? generatedAtFormatter.format(date)
    : "Unknown";
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** "just now", "3 min ago", "5 hr ago", "2 days ago", then the date. */
export function formatGeneratedAgo(value: string, now = Date.now()) {
  const date = new Date(value);
  const time = date.getTime();
  if (!Number.isFinite(time)) return "Unknown";
  const elapsed = Math.max(0, now - time);
  if (elapsed < MINUTE_MS) return "just now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)} hr ago`;
  const days = Math.floor(elapsed / DAY_MS);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return generatedDateFormatter.format(date);
}

export function formatGeneratedAtUtc(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "Unknown";
  }

  const hour = date.getUTCHours();
  const hour12 = hour % 12 || 12;
  const minute = date.getUTCMinutes().toString().padStart(2, "0");

  return `${utcMonthNames[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}, ${hour12}:${minute} ${hour < 12 ? "AM" : "PM"} UTC`;
}

export function syncBrowseUrl(
  nextState: BrowseCatalogState,
  mode: "push" | "replace",
) {
  const nextHref = buildBrowseStateHref(nextState);
  const historyMethod =
    mode === "push" ? window.history.pushState : window.history.replaceState;

  historyMethod.call(window.history, null, "", nextHref);
}

export function persistBrowseState(state: BrowseCatalogState) {
  try {
    window.sessionStorage.setItem(
      BROWSE_SESSION_STORAGE_KEY,
      JSON.stringify(state),
    );
  } catch {
    // Ignore session storage failures and keep URL-based state as the fallback.
  }
}

export function readPersistedBrowseState() {
  try {
    const storedState = window.sessionStorage.getItem(
      BROWSE_SESSION_STORAGE_KEY,
    );
    if (!storedState) {
      return null;
    }

    const stored = JSON.parse(storedState) as BrowseQuery & {
      sortChosen?: boolean;
    };
    const state = browseStateFromQuery(stored);
    // Saved before the choice was recorded, a saved sort was a picked one.
    return stored.sortChosen === false
      ? { ...state, sort: defaultBrowseSort(state.q), sortChosen: false }
      : state;
  } catch {
    return null;
  }
}

export function isHistoryTraversalNavigation() {
  const [navigationEntry] = window.performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];

  return navigationEntry?.type === "back_forward";
}

/**
 * Where the preview sits. Beside the row's name when it fits between the
 * name and the row's stars; otherwise just below the row (or above it, near
 * the bottom of the window), so the hovered row's facts always stay in view.
 * Never over the search and filters.
 */
export function getHoverPreviewAnchor({
  factsLeft,
  guardBottom,
  nameRight,
  rowBottom,
  rowTop,
  trayLeft,
  trayRight,
  viewportHeight,
  viewportWidth,
}: {
  /** Where the row's stars and date begin (the preview keeps clear of them). */
  factsLeft?: number;
  /** The bottom of the search and filters: the preview stays below it. */
  guardBottom: number;
  nameRight: number;
  rowBottom: number;
  rowTop: number;
  trayLeft: number;
  trayRight: number;
  viewportHeight: number;
  viewportWidth: number;
}): HoverPreviewAnchor | null {
  const margin = 16;
  const maxLeft = Math.min(
    trayRight - HOVER_PREVIEW_WIDTH_PX - 8,
    viewportWidth - HOVER_PREVIEW_WIDTH_PX - margin,
  );
  const left = Math.max(
    trayLeft + 8,
    Math.min(nameRight + HOVER_PREVIEW_GAP_PX, maxLeft),
  );
  const minTop = Math.max(margin, guardBottom + 12);
  const maxTop = viewportHeight - HOVER_PREVIEW_HEIGHT_PX - margin;
  // No room between the controls and the bottom of the window: no preview,
  // rather than one over the search field or cut off.
  if (maxTop < minTop) return null;

  const clearOfFacts =
    factsLeft === undefined ||
    left + HOVER_PREVIEW_WIDTH_PX + HOVER_PREVIEW_FACTS_GAP_PX <= factsLeft;
  if (clearOfFacts) {
    const centred = (rowTop + rowBottom) / 2 - HOVER_PREVIEW_HEIGHT_PX / 2;
    return {
      left,
      top: Math.min(maxTop, Math.max(minTop, centred)),
      placement: "beside",
    };
  }

  const below = rowBottom + HOVER_PREVIEW_ROW_GAP_PX;
  if (below <= maxTop) return { left, top: below, placement: "below" };
  const above = rowTop - HOVER_PREVIEW_ROW_GAP_PX - HOVER_PREVIEW_HEIGHT_PX;
  if (above >= minTop) return { left, top: above, placement: "above" };
  return null;
}
