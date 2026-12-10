import {
  DEFAULT_BROWSE_SORT,
  normalizeBrowseQuery,
  pickedBrowseSort,
} from "~/features/browse/catalog";
import type { BrowseQuery, BrowseSort } from "~/features/browse/catalog";

/**
 * What the catalog shows. `sort` is the order in effect; `sortChosen` says
 * whether the visitor picked it. Unpicked, the list is by relevance and a
 * search lists the best matches (closest names first, then by relevance).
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
  return {
    ...normalized,
    sortChosen: pickedBrowseSort(query.sort) !== null,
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
 * it (and it is not the plain list's own Relevance), so a shared search
 * opens in the same order it was in ("Relevance" and "Best match" stay
 * apart).
 */
export function buildBrowseStateHref(
  state: Omit<BrowseCatalogState, "sortChosen"> & { sortChosen?: boolean },
  pathname = "/browse",
) {
  const q = state.q.trim();
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  const chosen = state.sortChosen ?? state.sort !== DEFAULT_BROWSE_SORT;
  if (chosen && (q || state.sort !== DEFAULT_BROWSE_SORT))
    params.set("sort", state.sort);
  if (state.minStars > 0) params.set("minStars", String(state.minStars));
  if (state.page > 1) params.set("page", String(state.page));
  const queryString = params.toString();
  return queryString ? `${pathname}?${queryString}` : pathname;
}

export type HoverPreviewStatus = "idle" | "loading" | "ready" | "error";

/** A listing's diagram, as its hover preview draws it. */
export interface PreviewDiagram {
  /** The Mermaid source. */
  chart: string;
  /**
   * Its layout stored on the server (src/server/diagram-layout/), drawn
   * without Mermaid once checked (layout-check.ts); absent when it has none.
   */
  layout?: unknown;
}

export interface HoverPreviewAnchor {
  left: number;
  top: number;
  /** The card's width: narrower when the names leave less room. */
  width: number;
  /** Beside the row's name, or clear of the row below or above it. */
  placement: "beside" | "below" | "above";
}

/** A listing's place on screen, as the preview keeps clear of it. */
export interface PreviewRowBounds {
  top: number;
  bottom: number;
  /** Where the row's own words on the left end (its name, an ad's line). */
  leftEnd: number;
  /** Where the row's facts on the right begin (language, stars, an ad's link). */
  rightStart?: number;
  /** The ad row: nothing of it is ever covered. */
  sponsor?: boolean;
}

export interface HoverPreviewState {
  /** The next row's preview, opened right after another: no entrance. */
  instant: boolean;
  /** One per row and generation, so a preview never shows another's diagram. */
  key: string;
  repoLabel: string;
  top: number;
  left: number;
  width: number;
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
/** Narrower than this the diagram turns to specks: no preview instead. */
const HOVER_PREVIEW_MIN_WIDTH_PX = 300;
/** The card's head (name, LED) and the tray's lip under its diagram. */
const HOVER_PREVIEW_CHROME_PX = 46;
/** The diagram area's shape (444 × 290 at the full width). */
const HOVER_PREVIEW_BODY_RATIO = 290 / 444;
/** Room between the end of the longest name beside it and the preview. */
const HOVER_PREVIEW_GAP_PX = 32;
/** Room kept between a preview beside the name and the rows' facts. */
const HOVER_PREVIEW_FACTS_GAP_PX = 16;
/** Room between the row and a preview just below or above it. */
const HOVER_PREVIEW_ROW_GAP_PX = 8;
/** A short rest before the first preview, so passing over rows shows none. */
export const HOVER_PREVIEW_OPEN_DELAY_MS = 150;
/** Once one is open, the next row's preview follows at once. */
export const HOVER_PREVIEW_WARM_MS = 400;

const MAX_CACHED_DIAGRAM_PREVIEWS = 60;
const diagramPreviewCache = new Map<string, PreviewDiagram>();

export function getCachedDiagramPreview(key: string) {
  const diagram = diagramPreviewCache.get(key);
  if (diagram === undefined) {
    return undefined;
  }

  diagramPreviewCache.delete(key);
  diagramPreviewCache.set(key, diagram);
  return diagram;
}

export function cacheDiagramPreview(key: string, diagram: PreviewDiagram) {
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
      ? { ...state, sort: DEFAULT_BROWSE_SORT, sortChosen: false }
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

/** The diagram area's height in a card of this width. */
export function hoverPreviewBodyHeight(width: number) {
  return Math.round((width - 16) * HOVER_PREVIEW_BODY_RATIO);
}

function hoverPreviewHeight(width: number) {
  return hoverPreviewBodyHeight(width) + HOVER_PREVIEW_CHROME_PX;
}

/**
 * Where the preview sits: right of the names, never over a neighbouring
 * row's name or any part of the ad row. Beside the hovered row when it fits
 * between the names and the facts column (narrower if it must); otherwise
 * just below the row (or above it, near the bottom of the window), where it
 * may cover other rows' facts but never the hovered row's. Never over the
 * search and filters; no preview when none of that fits.
 */
export function getHoverPreviewAnchor({
  guardBottom,
  hovered,
  rows,
  trayLeft,
  trayRight,
  viewportHeight,
  viewportWidth,
}: {
  /** The bottom of the search and filters: the preview stays below it. */
  guardBottom: number;
  hovered: PreviewRowBounds;
  /** Every listing in the tray (the hovered one included). */
  rows: PreviewRowBounds[];
  trayLeft: number;
  trayRight: number;
  viewportHeight: number;
  viewportWidth: number;
}): HoverPreviewAnchor | null {
  const margin = 16;
  // A row that was never laid out (nothing to measure): the default place.
  if (hovered.bottom <= hovered.top) {
    return {
      left: trayLeft,
      top: hovered.top,
      width: HOVER_PREVIEW_WIDTH_PX,
      placement: "beside",
    };
  }
  const tallest = hoverPreviewHeight(HOVER_PREVIEW_WIDTH_PX);
  const minTop = Math.max(margin, guardBottom + 12);
  const maxTop = viewportHeight - tallest - margin;
  // No room between the controls and the bottom of the window: no preview,
  // rather than one over the search field or cut off.
  if (maxTop < minTop) return null;
  const outerRight = Math.min(trayRight - 8, viewportWidth - margin);

  /** The card's left edge and width at this height, clear of what it spans. */
  const fit = (top: number, coverFacts: boolean) => {
    const spanned = [hovered, ...rows].filter(
      (row) => row.bottom > top && row.top < top + tallest,
    );
    const left = Math.max(
      trayLeft + 8,
      ...spanned.map((row) => row.leftEnd + HOVER_PREVIEW_GAP_PX),
    );
    const right = Math.min(
      outerRight,
      ...spanned
        .filter((row) => row.rightStart !== undefined)
        .filter((row) => !coverFacts || row.sponsor || row === hovered)
        .map((row) => row.rightStart! - HOVER_PREVIEW_FACTS_GAP_PX),
    );
    const width = Math.min(HOVER_PREVIEW_WIDTH_PX, Math.floor(right - left));
    return width >= HOVER_PREVIEW_MIN_WIDTH_PX ? { left, width } : null;
  };

  const centre = (hovered.top + hovered.bottom) / 2;
  const besideTop = Math.min(maxTop, Math.max(minTop, centre - tallest / 2));
  const beside = fit(besideTop, false);
  if (beside) {
    // A narrower card is shorter: centre that one on the row.
    const height = hoverPreviewHeight(beside.width);
    const top = Math.min(
      viewportHeight - height - margin,
      Math.max(minTop, centre - height / 2),
    );
    return { ...beside, top: Math.round(top), placement: "beside" };
  }

  const below = hovered.bottom + HOVER_PREVIEW_ROW_GAP_PX;
  if (below <= maxTop) {
    const place = fit(below, true);
    if (place) return { ...place, top: below, placement: "below" };
  }
  const above = hovered.top - HOVER_PREVIEW_ROW_GAP_PX - tallest;
  if (above >= minTop) {
    const place = fit(above, true);
    if (place) return { ...place, top: above, placement: "above" };
  }
  return null;
}
