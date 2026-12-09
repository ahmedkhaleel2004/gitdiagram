"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type { BrowseIndexEntry } from "~/features/browse/catalog";
import {
  cacheDiagramPreview,
  getCachedDiagramPreview,
  getHoverPreviewAnchor,
  HOVER_PREVIEW_MEDIA_QUERY,
  HOVER_PREVIEW_OPEN_DELAY_MS,
  HOVER_PREVIEW_WARM_MS,
  HOVER_PREVIEW_WIDTH_PX,
  hoverPreviewBodyHeight,
  type HoverPreviewState,
  type HoverPreviewStatus,
  type PreviewRowBounds,
} from "~/components/browse-catalog-shared";
import { useDiagramMedia } from "~/hooks/use-diagram-media";

function preloadBrowseDiagramPreviewChart() {
  void import("~/components/browse-diagram-preview").then((module) =>
    module.preloadCarvedPreview(),
  );
}

function carveAhead(diagram: string) {
  void import("~/components/browse-diagram-preview").then((module) =>
    module.carvePreviewAhead(diagram),
  );
}

/**
 * A pause on a row long enough to say the pointer is not just passing:
 * its diagram is fetched and carved from here, while the preview still
 * waits out the rest of its hover intent.
 */
const PREVIEW_PREFETCH_DWELL_MS = 25;
/**
 * When warm (moving between rows), an already-cached row opens at once; an
 * uncached row waits this beat so sweeping across intermediate rows does not
 * kick off wasted fetches and main-thread Mermaid renders.
 */
const WARM_UNCACHED_OPEN_DELAY_MS = 35;
/** Brief pause before fetching nearby rows' diagrams while a preview rests open. */
const NEARBY_FETCH_DELAY_MS = 80;

type PreviewItem = Pick<
  BrowseIndexEntry,
  "username" | "repo" | "lastSuccessfulAt"
>;

const previewKey = (item: PreviewItem) =>
  `${item.username}/${item.repo}@${item.lastSuccessfulAt}`;

/** Diagrams on their way, so a row fetched ahead is not fetched twice. */
const pendingDiagrams = new Map<string, Promise<string>>();

/**
 * A listing's diagram, from this visit's cache or the preview API. Not
 * cancelled when the pointer moves on: it lands in the cache for the next
 * hover.
 */
function requestPreviewDiagram(item: PreviewItem): Promise<string> {
  const key = previewKey(item);
  const cached =
    getCachedDiagramPreview(key) ??
    getCachedDiagramPreview(`${item.username}/${item.repo}`);
  if (cached) return Promise.resolve(cached);
  const pending = pendingDiagrams.get(key);
  if (pending) return pending;
  const request = fetch(
    `/api/diagram-preview?username=${encodeURIComponent(item.username)}&repo=${encodeURIComponent(item.repo)}&lastSuccessfulAt=${encodeURIComponent(item.lastSuccessfulAt)}`,
    { credentials: "omit", method: "GET" },
  )
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`Failed to load preview (${response.status}).`);
      }
      const payload = (await response.json()) as { diagram?: string };
      const diagram = payload.diagram?.trim();
      if (!diagram) throw new Error("Preview diagram missing.");
      cacheDiagramPreview(key, diagram);
      return diagram;
    })
    .finally(() => pendingDiagrams.delete(key));
  pendingDiagrams.set(key, request);
  return request;
}

/** Runs when the page has a moment to spare (soon, at the latest). */
function whenIdle(task: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(task, { timeout: 1500 });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(task, 200);
  return () => window.clearTimeout(handle);
}

interface UseBrowseHoverPreviewParams {
  initialPreviewDiagrams?: Record<string, string>;
}

/** The boxes of what a row shows: each run of text, each picture. */
function visibleBoxes(row: Element): DOMRect[] {
  const boxes: DOMRect[] = [];
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  // (A DOM without layout, as in tests, measures no text.)
  const measurable = typeof range.getBoundingClientRect === "function";
  for (
    let node = walker.nextNode();
    node && measurable;
    node = walker.nextNode()
  ) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    boxes.push(range.getBoundingClientRect());
  }
  for (const picture of row.querySelectorAll("img, svg, picture, canvas"))
    boxes.push(picture.getBoundingClientRect());
  return boxes.filter((box) => box.width > 0 && box.height > 0);
}

/** Where a listing's words end and its facts begin, as the preview sees it. */
function measureRow(
  row: Element,
  rect = row.getBoundingClientRect(),
): PreviewRowBounds {
  if (row.hasAttribute("aria-label")) {
    // The ad row: whatever it shows on the left and on the right.
    const middle = (rect.left + rect.right) / 2;
    let leftEnd = rect.left;
    let rightStart = rect.right;
    for (const box of visibleBoxes(row)) {
      if ((box.left + box.right) / 2 < middle)
        leftEnd = Math.max(leftEnd, box.right);
      else rightStart = Math.min(rightStart, box.left);
    }
    return {
      top: rect.top,
      bottom: rect.bottom,
      leftEnd,
      rightStart,
      sponsor: true,
    };
  }
  // The name's own words (and an "old name" or "formerly" line), not the
  // width of the column they sit in.
  const name = row.querySelector("[data-repo-name]");
  const nameCell = name?.closest("td");
  const words = nameCell ? visibleBoxes(nameCell) : [];
  const facts = row.querySelector("[data-row-facts]")?.getBoundingClientRect();
  return {
    top: rect.top,
    bottom: rect.bottom,
    leftEnd: words.length
      ? Math.max(...words.map((box) => box.right))
      : (name?.getBoundingClientRect().right ?? rect.left),
    rightStart: facts?.left,
  };
}

const MAX_PREVIEW_HEIGHT_PX =
  hoverPreviewBodyHeight(HOVER_PREVIEW_WIDTH_PX) + 46;

/** The preview's place beside a row, read when it opens. */
function anchorBesideRow(row: HTMLElement) {
  const tray = row.closest("[data-browse-tray]");
  const hoveredRect = row.getBoundingClientRect();
  const trayRect = tray?.getBoundingClientRect() ?? hoveredRect;
  const guardRect = document
    .querySelector("[data-browse-controls]")
    ?.getBoundingClientRect();
  // Only rows within one preview height of the hovered row (or the sponsor row)
  // can ever be spanned by `getHoverPreviewAnchor`; skip TreeWalker on the rest.
  const bandTop = hoveredRect.top - MAX_PREVIEW_HEIGHT_PX - 24;
  const bandBottom = hoveredRect.bottom + MAX_PREVIEW_HEIGHT_PX + 24;
  const rows: PreviewRowBounds[] = [];
  if (tray) {
    for (const candidate of tray.querySelectorAll("tbody > tr")) {
      const rect = candidate.getBoundingClientRect();
      if (
        candidate === row ||
        candidate.hasAttribute("aria-label") ||
        (rect.bottom > bandTop && rect.top < bandBottom)
      ) {
        rows.push(measureRow(candidate, rect));
      }
    }
  }

  return getHoverPreviewAnchor({
    guardBottom: guardRect?.bottom ?? 0,
    hovered: measureRow(row, hoveredRect),
    rows,
    trayLeft: trayRect.left,
    trayRight: trayRect.right,
    viewportHeight: window.innerHeight,
    viewportWidth: window.innerWidth,
  });
}

export function useBrowseHoverPreview({
  initialPreviewDiagrams,
}: UseBrowseHoverPreviewParams) {
  const desktopHoverEnabled = useDiagramMedia(HOVER_PREVIEW_MEDIA_QUERY);
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(
    null,
  );
  const [hoverPreviewDiagram, setHoverPreviewDiagram] = useState<string | null>(
    null,
  );
  const [hoverPreviewStatus, setHoverPreviewStatus] =
    useState<HoverPreviewStatus>("idle");
  const hoverIntentTimeoutRef = useRef<number | null>(null);
  const prefetchTimeoutRef = useRef<number | null>(null);
  /** Work queued for idle moments while a preview is open (rows beside it). */
  const cancelIdleWorkRef = useRef<(() => void) | null>(null);
  /** The row under the pointer, whether or not its preview has opened. */
  const pointerKeyRef = useRef<string | null>(null);
  const activeHoverPreviewKeyRef = useRef<string | null>(null);
  /** When the last preview closed: a row hovered soon after opens at once. */
  const lastClosedAtRef = useRef(Number.NEGATIVE_INFINITY);

  const clearHoverIntentTimeout = useCallback(() => {
    if (hoverIntentTimeoutRef.current !== null) {
      window.clearTimeout(hoverIntentTimeoutRef.current);
      hoverIntentTimeoutRef.current = null;
    }
    if (prefetchTimeoutRef.current !== null) {
      window.clearTimeout(prefetchTimeoutRef.current);
      prefetchTimeoutRef.current = null;
    }
    cancelIdleWorkRef.current?.();
    cancelIdleWorkRef.current = null;
  }, []);

  const closeHoverPreview = useCallback(() => {
    clearHoverIntentTimeout();
    pointerKeyRef.current = null;
    if (activeHoverPreviewKeyRef.current !== null) {
      lastClosedAtRef.current = performance.now();
      activeHoverPreviewKeyRef.current = null;
      setHoverPreview(null);
      setHoverPreviewDiagram(null);
      setHoverPreviewStatus("idle");
    }
  }, [clearHoverIntentTimeout]);

  useEffect(() => {
    if (!initialPreviewDiagrams) {
      return;
    }

    for (const [key, diagram] of Object.entries(initialPreviewDiagrams)) {
      cacheDiagramPreview(key, diagram);
    }
  }, [initialPreviewDiagrams]);

  useEffect(() => {
    if (desktopHoverEnabled) {
      // The carver is ready before the first hover, once the page is idle.
      return whenIdle(() =>
        import("~/components/browse-diagram-preview").then((module) =>
          module.warmPreviewCarver(),
        ),
      );
    }

    closeHoverPreview();
  }, [closeHoverPreview, desktopHoverEnabled]);

  useEffect(() => {
    if (!hoverPreview) {
      return;
    }

    const hidePreview = () => closeHoverPreview();
    window.addEventListener("scroll", hidePreview, true);
    window.addEventListener("resize", hidePreview);

    return () => {
      window.removeEventListener("scroll", hidePreview, true);
      window.removeEventListener("resize", hidePreview);
    };
  }, [closeHoverPreview, hoverPreview]);

  useEffect(() => {
    return () => {
      closeHoverPreview();
    };
  }, [closeHoverPreview]);

  /** While a preview rests open, the rows beside it are made ready too. */
  const prepareNearby = useCallback((key: string, nearby: PreviewItem[]) => {
    const queue = [...nearby];
    const next = () => {
      cancelIdleWorkRef.current = null;
      const item = queue.shift();
      if (!item || activeHoverPreviewKeyRef.current !== key) return;
      requestPreviewDiagram(item)
        .then((diagram) => {
          if (activeHoverPreviewKeyRef.current !== key) return;
          // One carving per idle moment: each holds the page for a beat.
          cancelIdleWorkRef.current = whenIdle(() => {
            if (activeHoverPreviewKeyRef.current !== key) return;
            carveAhead(diagram);
            cancelIdleWorkRef.current = whenIdle(next);
          });
        })
        .catch(() => {
          if (activeHoverPreviewKeyRef.current === key) next();
        });
    };
    const handle = window.setTimeout(next, NEARBY_FETCH_DELAY_MS);
    cancelIdleWorkRef.current = () => window.clearTimeout(handle);
  }, []);

  const handleRepoHoverStart = useCallback(
    (item: BrowseIndexEntry, row: HTMLElement, nearby: PreviewItem[] = []) => {
      if (!desktopHoverEnabled) {
        return;
      }

      preloadBrowseDiagramPreviewChart();
      clearHoverIntentTimeout();
      const repoLabel = `${item.username}/${item.repo}`;
      const key = previewKey(item);
      pointerKeyRef.current = key;
      const warm =
        performance.now() - lastClosedAtRef.current < HOVER_PREVIEW_WARM_MS;
      const alreadyCachedDiagram =
        getCachedDiagramPreview(key) ?? getCachedDiagramPreview(repoLabel);
      const openDelay = warm
        ? alreadyCachedDiagram
          ? 0
          : WARM_UNCACHED_OPEN_DELAY_MS
        : HOVER_PREVIEW_OPEN_DELAY_MS;

      // Fetch and carve once the pointer rests, ahead of the intent.
      if (!alreadyCachedDiagram && openDelay > PREVIEW_PREFETCH_DWELL_MS) {
        prefetchTimeoutRef.current = window.setTimeout(() => {
          prefetchTimeoutRef.current = null;
          requestPreviewDiagram(item)
            .then((diagram) => {
              if (pointerKeyRef.current === key) carveAhead(diagram);
            })
            .catch(() => {
              // The preview's own request reports it, if it opens.
            });
        }, PREVIEW_PREFETCH_DWELL_MS);
      }

      hoverIntentTimeoutRef.current = window.setTimeout(() => {
        hoverIntentTimeoutRef.current = null;
        const anchor = anchorBesideRow(row);
        if (!anchor) {
          return;
        }
        activeHoverPreviewKeyRef.current = key;
        setHoverPreview({ instant: warm, key, repoLabel, ...anchor });

        const cachedDiagram =
          getCachedDiagramPreview(key) ?? getCachedDiagramPreview(repoLabel);
        if (cachedDiagram) {
          setHoverPreviewDiagram(cachedDiagram);
          setHoverPreviewStatus("ready");
          prepareNearby(key, nearby);
          return;
        }

        setHoverPreviewDiagram(null);
        setHoverPreviewStatus("loading");
        requestPreviewDiagram(item)
          .then((diagram) => {
            if (activeHoverPreviewKeyRef.current !== key) return;
            startTransition(() => {
              setHoverPreviewDiagram(diagram);
              setHoverPreviewStatus("ready");
            });
            prepareNearby(key, nearby);
          })
          .catch(() => {
            if (activeHoverPreviewKeyRef.current !== key) return;
            setHoverPreviewDiagram(null);
            setHoverPreviewStatus("error");
          });
      }, openDelay);
    },
    [clearHoverIntentTimeout, desktopHoverEnabled, prepareNearby],
  );

  return {
    closeHoverPreview,
    desktopHoverEnabled,
    handleRepoHoverStart,
    hoverPreview,
    hoverPreviewDiagram,
    hoverPreviewStatus,
  };
}
