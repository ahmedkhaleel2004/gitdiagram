"use client";

import { useCallback, useEffect, useRef, useState } from "react";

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
  type PreviewDiagram,
  type PreviewRowBounds,
} from "~/components/browse-catalog-shared";
import type * as PreviewModuleExports from "~/components/browse-diagram-preview";
import { useDiagramMedia } from "~/hooks/use-diagram-media";

type PreviewModule = typeof PreviewModuleExports;

/** The preview's drawing code, once it is in (loaded on idle, or on a hover). */
let previewModule: PreviewModule | null = null;
let previewModuleLoad: Promise<PreviewModule> | null = null;

function loadPreviewModule(): Promise<PreviewModule> {
  previewModuleLoad ??= import("~/components/browse-diagram-preview").then(
    (module) => {
      previewModule = module;
      return module;
    },
    (error: unknown) => {
      previewModuleLoad = null;
      throw error;
    },
  );
  return previewModuleLoad;
}

/**
 * A pause on a row long enough to say the pointer is not just passing:
 * its diagram is fetched and carved from here, while the preview still
 * waits out the rest of its hover intent.
 */
const PREVIEW_PREFETCH_DWELL_MS = 40;
/**
 * Moving from one open preview to the next row, the open card stays until
 * the next row's diagram is drawn (instead of blinking out and back), for
 * this long at most; then the next row's card opens, waiting.
 */
const PREVIEW_SWAP_WAIT_MS = 220;
/** Brief pause before fetching nearby rows' diagrams while a preview rests open. */
const NEARBY_FETCH_DELAY_MS = 80;
/** The page is taken to have stopped scrolling after this long without a scroll. */
const SCROLL_SETTLE_MS = 120;
/** A preview request that hangs this long is given up and tried again. */
const PREVIEW_REQUEST_TIMEOUT_MS = 10_000;
/**
 * A preview that could not be fetched for a passing reason (the address's
 * request budget, a busy server, the network) is tried again after these
 * pauses while the pointer stays on its row: past the 10 s the site's
 * per-address guard blocks for (docs/operations/traffic-protection.md).
 */
const RETRY_DELAYS_MS = [1500, 4000, 8000];

/** The layout version this build draws: the preview asks for its stored layout. */
const LAYOUT_VERSION = process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "";

type PreviewItem = Pick<
  BrowseIndexEntry,
  "username" | "repo" | "lastSuccessfulAt"
>;

const previewKey = (item: PreviewItem) =>
  `${item.username}/${item.repo}@${item.lastSuccessfulAt}`;
const repoLabelOf = (item: PreviewItem) => `${item.username}/${item.repo}`;

/** Why a listing's diagram could not be fetched; `passing` may be retried. */
class PreviewUnavailable extends Error {
  constructor(
    message: string,
    readonly passing: boolean,
  ) {
    super(message);
  }
}

/** Diagrams on their way, so a row fetched ahead is not fetched twice. */
const pendingDiagrams = new Map<string, Promise<PreviewDiagram>>();
/** Listings with no diagram to preview (404), not asked again this visit. */
const missingDiagrams = new Set<string>();

function cachedPreview(item: PreviewItem): PreviewDiagram | undefined {
  return (
    getCachedDiagramPreview(previewKey(item)) ??
    getCachedDiagramPreview(repoLabelOf(item))
  );
}

/**
 * A listing's diagram (with its stored layout, when it has one), from this
 * visit's cache or the preview API. Not cancelled when the pointer moves
 * on: it lands in the cache for the next hover.
 */
function requestPreviewDiagram(item: PreviewItem): Promise<PreviewDiagram> {
  const key = previewKey(item);
  const cached = cachedPreview(item);
  if (cached) return Promise.resolve(cached);
  if (missingDiagrams.has(key))
    return Promise.reject(new PreviewUnavailable("no diagram (404)", false));
  const pending = pendingDiagrams.get(key);
  if (pending) return pending;
  const query = new URLSearchParams({
    username: item.username,
    repo: item.repo,
    lastSuccessfulAt: item.lastSuccessfulAt,
  });
  if (LAYOUT_VERSION) query.set("layout", LAYOUT_VERSION);
  const request = fetch(`/api/diagram-preview?${query}`, {
    credentials: "omit",
    method: "GET",
    signal: AbortSignal.timeout(PREVIEW_REQUEST_TIMEOUT_MS),
  })
    .then(async (response) => {
      if (!response.ok) {
        if (response.status === 404) missingDiagrams.add(key);
        throw new PreviewUnavailable(
          `the preview API answered ${response.status}`,
          response.status === 429 || response.status >= 500,
        );
      }
      const payload = (await response.json()) as {
        diagram?: string;
        layout?: unknown;
      };
      const chart = payload.diagram?.trim();
      if (!chart)
        throw new PreviewUnavailable("the answer has no diagram", false);
      const diagram: PreviewDiagram =
        payload.layout === undefined
          ? { chart }
          : { chart, layout: payload.layout };
      cacheDiagramPreview(key, diagram);
      return diagram;
    })
    .catch((error: unknown) => {
      if (error instanceof PreviewUnavailable) throw error;
      // The network, before the answer or in the middle of its body.
      throw new PreviewUnavailable(
        `the request failed (${error instanceof Error ? error.message : String(error)})`,
        true,
      );
    })
    .finally(() => pendingDiagrams.delete(key));
  pendingDiagrams.set(key, request);
  return request;
}

/** Fetched and carved: resolves once the row's preview would draw at once. */
function prepareRow(item: PreviewItem): Promise<boolean> {
  return Promise.all([requestPreviewDiagram(item), loadPreviewModule()]).then(
    ([diagram, module]) => module.carvePreviewAhead(diagram),
  );
}

/** Whether the row's preview would open with its diagram drawn. */
function rowDrawsAtOnce(item: PreviewItem): boolean {
  const diagram = cachedPreview(item);
  return Boolean(diagram && previewModule?.previewDrawsAtOnce(diagram));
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
  const [hoverPreviewDiagram, setHoverPreviewDiagram] =
    useState<PreviewDiagram | null>(null);
  const [hoverPreviewStatus, setHoverPreviewStatus] =
    useState<HoverPreviewStatus>("idle");
  const hoverIntentTimeoutRef = useRef<number | null>(null);
  const prefetchTimeoutRef = useRef<number | null>(null);
  /** The open card's next try, kept while the pointer slips over other rows. */
  const retryTimeoutRef = useRef<number | null>(null);
  /** A row left for another: closes unless the next row takes over first. */
  const closeTimeoutRef = useRef<number | null>(null);
  /** Work queued for idle moments while a preview is open (rows beside it). */
  const cancelIdleWorkRef = useRef<(() => void) | null>(null);
  /** The row under the pointer, whether or not its preview has opened. */
  const pointerKeyRef = useRef<string | null>(null);
  const activeHoverPreviewKeyRef = useRef<string | null>(null);
  /** When the last preview closed: a row hovered soon after opens at once. */
  const lastClosedAtRef = useRef(Number.NEGATIVE_INFINITY);
  /** Each row's failure logged once per reason. */
  const loggedFailuresRef = useRef(new Set<string>());
  /** The row the pointer is on, to reopen its preview after a scroll. */
  const pointerRowRef = useRef<{
    item: BrowseIndexEntry;
    row: HTMLElement;
    nearby: PreviewItem[];
  } | null>(null);
  const scrollSettleRef = useRef<number | null>(null);
  const hoverStartRef = useRef<
    (item: BrowseIndexEntry, row: HTMLElement, nearby?: PreviewItem[]) => void
  >(() => {});

  const clearHoverIntentTimeout = useCallback(() => {
    for (const ref of [hoverIntentTimeoutRef, prefetchTimeoutRef]) {
      if (ref.current !== null) {
        window.clearTimeout(ref.current);
        ref.current = null;
      }
    }
    cancelIdleWorkRef.current?.();
    cancelIdleWorkRef.current = null;
  }, []);

  const cancelPendingClose = useCallback(() => {
    if (closeTimeoutRef.current !== null) {
      window.clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  }, []);

  const cancelRetry = useCallback(() => {
    if (retryTimeoutRef.current !== null) {
      window.clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
  }, []);

  /** Puts the card away; the row under the pointer is still known. */
  const hideCard = useCallback(() => {
    cancelPendingClose();
    clearHoverIntentTimeout();
    cancelRetry();
    if (activeHoverPreviewKeyRef.current !== null) {
      lastClosedAtRef.current = performance.now();
      activeHoverPreviewKeyRef.current = null;
      setHoverPreview(null);
      setHoverPreviewDiagram(null);
      setHoverPreviewStatus("idle");
    }
  }, [cancelPendingClose, cancelRetry, clearHoverIntentTimeout]);

  const closeHoverPreview = useCallback(() => {
    hideCard();
    pointerKeyRef.current = null;
    pointerRowRef.current = null;
    if (scrollSettleRef.current !== null) {
      window.clearTimeout(scrollSettleRef.current);
      scrollSettleRef.current = null;
    }
  }, [hideCard]);

  /**
   * The pointer left a row. Moving straight onto the next row hands the
   * open card over to it (no blink); anywhere else, it closes.
   */
  const handleRepoHoverEnd = useCallback(() => {
    cancelPendingClose();
    closeTimeoutRef.current = window.setTimeout(closeHoverPreview, 0);
  }, [cancelPendingClose, closeHoverPreview]);

  const logFailure = useCallback((label: string, reason: string) => {
    const id = `${label}\u0000${reason}`;
    if (loggedFailuresRef.current.has(id)) return;
    loggedFailuresRef.current.add(id);
    console.warn(`[gitdiagram] No preview of ${label}: ${reason}.`);
  }, []);

  useEffect(() => {
    if (!initialPreviewDiagrams) {
      return;
    }

    for (const [key, chart] of Object.entries(initialPreviewDiagrams)) {
      cacheDiagramPreview(key, { chart });
    }
  }, [initialPreviewDiagrams]);

  useEffect(() => {
    if (desktopHoverEnabled) {
      // The carver is ready before the first hover, once the page is idle.
      return whenIdle(() => {
        loadPreviewModule().then(
          (module) => module.preloadCarvedPreview(),
          (error: unknown) =>
            console.warn(
              "[gitdiagram] The browse preview's code could not load:",
              error,
            ),
        );
      });
    }

    closeHoverPreview();
  }, [closeHoverPreview, desktopHoverEnabled]);

  // While the page scrolls (or the window resizes) the rows move under the
  // card: it goes away, and comes back on the row under the pointer once
  // they settle. (A row that stays under a resting pointer gets no new
  // mouseenter, so without this its preview would never come back.)
  useEffect(() => {
    if (!desktopHoverEnabled) return;
    const settle = () => {
      scrollSettleRef.current = null;
      const pointer = pointerRowRef.current;
      if (pointer && pointer.row.isConnected && pointer.row.matches(":hover"))
        hoverStartRef.current(pointer.item, pointer.row, pointer.nearby);
    };
    const onMove = (event: Event) => {
      const pointer = pointerRowRef.current;
      if (!pointer && activeHoverPreviewKeyRef.current === null) return;
      // Only a scroll that moves the rows (the page's, or a box holding them).
      const target = event.target;
      if (
        event.type === "scroll" &&
        target instanceof Element &&
        !target.contains(
          pointer?.row ?? document.querySelector("[data-browse-tray]"),
        )
      )
        return;
      hideCard();
      if (scrollSettleRef.current !== null)
        window.clearTimeout(scrollSettleRef.current);
      scrollSettleRef.current = window.setTimeout(settle, SCROLL_SETTLE_MS);
    };
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      if (scrollSettleRef.current !== null) {
        window.clearTimeout(scrollSettleRef.current);
        scrollSettleRef.current = null;
      }
    };
  }, [desktopHoverEnabled, hideCard]);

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
          // One carving per idle moment: one laid out here (no stored
          // layout) holds the page for a beat.
          cancelIdleWorkRef.current = whenIdle(() => {
            if (activeHoverPreviewKeyRef.current !== key) return;
            void previewModule?.carvePreviewAhead(diagram);
            cancelIdleWorkRef.current = whenIdle(next);
          });
        })
        .catch(() => {
          // Reported if that row's own preview opens.
          if (activeHoverPreviewKeyRef.current === key) next();
        });
    };
    const handle = window.setTimeout(next, NEARBY_FETCH_DELAY_MS);
    cancelIdleWorkRef.current = () => window.clearTimeout(handle);
  }, []);

  /** Fetches the open row's diagram, again after a passing failure. */
  const loadOpenPreview = useCallback(
    (item: BrowseIndexEntry, key: string, nearby: PreviewItem[]) => {
      const attempt = (index: number) => {
        requestPreviewDiagram(item).then(
          (diagram) => {
            if (activeHoverPreviewKeyRef.current !== key) return;
            setHoverPreviewDiagram(diagram);
            setHoverPreviewStatus("ready");
            prepareNearby(key, nearby);
          },
          (error: unknown) => {
            if (activeHoverPreviewKeyRef.current !== key) return;
            const delay =
              error instanceof PreviewUnavailable && error.passing
                ? RETRY_DELAYS_MS[index]
                : undefined;
            const reason =
              error instanceof Error ? error.message : String(error);
            logFailure(
              repoLabelOf(item),
              delay === undefined ? reason : `${reason}; trying again`,
            );
            if (delay !== undefined) {
              cancelRetry();
              retryTimeoutRef.current = window.setTimeout(() => {
                retryTimeoutRef.current = null;
                attempt(index + 1);
              }, delay);
              return;
            }
            setHoverPreviewDiagram(null);
            setHoverPreviewStatus("error");
          },
        );
      };
      attempt(0);
    },
    [cancelRetry, logFailure, prepareNearby],
  );

  const handleRepoHoverStart = useCallback(
    (item: BrowseIndexEntry, row: HTMLElement, nearby: PreviewItem[] = []) => {
      if (!desktopHoverEnabled) {
        return;
      }

      void loadPreviewModule().catch(() => {
        // Logged when the idle load or the card itself fails.
      });
      cancelPendingClose();
      pointerRowRef.current = { item, row, nearby };
      const key = previewKey(item);
      // Back onto the row whose preview is open (it never closed).
      if (activeHoverPreviewKeyRef.current === key) {
        pointerKeyRef.current = key;
        return;
      }
      clearHoverIntentTimeout();
      const repoLabel = repoLabelOf(item);
      pointerKeyRef.current = key;
      const open = activeHoverPreviewKeyRef.current !== null;
      const warm =
        open ||
        performance.now() - lastClosedAtRef.current < HOVER_PREVIEW_WARM_MS;

      /** Opens this row's preview (there is always a place for it). */
      const show = () => {
        if (pointerKeyRef.current !== key || !row.isConnected) return;
        const anchor = anchorBesideRow(row);
        cancelRetry();
        activeHoverPreviewKeyRef.current = key;
        setHoverPreview({ instant: warm, key, repoLabel, ...anchor });
        const cached = cachedPreview(item);
        setHoverPreviewDiagram(cached ?? null);
        setHoverPreviewStatus(cached ? "ready" : "loading");
        if (cached) prepareNearby(key, nearby);
        else loadOpenPreview(item, key, nearby);
      };

      // Drawn already: the card opens (or moves over) at once when warm.
      if (rowDrawsAtOnce(item)) {
        if (warm) show();
        else
          hoverIntentTimeoutRef.current = window.setTimeout(() => {
            hoverIntentTimeoutRef.current = null;
            show();
          }, HOVER_PREVIEW_OPEN_DELAY_MS);
        return;
      }

      // Fetched and carved once the pointer rests a beat, ahead of the
      // intent; a card already open moves over as soon as it is drawn.
      prefetchTimeoutRef.current = window.setTimeout(() => {
        prefetchTimeoutRef.current = null;
        prepareRow(item).then(
          (drawn) => {
            if (
              drawn &&
              open &&
              pointerKeyRef.current === key &&
              activeHoverPreviewKeyRef.current !== key
            ) {
              if (hoverIntentTimeoutRef.current !== null) {
                window.clearTimeout(hoverIntentTimeoutRef.current);
                hoverIntentTimeoutRef.current = null;
              }
              show();
            }
          },
          () => {
            // Reported by the preview's own request, if it opens.
          },
        );
      }, PREVIEW_PREFETCH_DWELL_MS);

      hoverIntentTimeoutRef.current = window.setTimeout(
        () => {
          hoverIntentTimeoutRef.current = null;
          show();
        },
        open
          ? PREVIEW_SWAP_WAIT_MS
          : warm
            ? PREVIEW_PREFETCH_DWELL_MS
            : HOVER_PREVIEW_OPEN_DELAY_MS,
      );
    },
    [
      cancelPendingClose,
      cancelRetry,
      clearHoverIntentTimeout,
      desktopHoverEnabled,
      loadOpenPreview,
      prepareNearby,
    ],
  );

  useEffect(() => {
    hoverStartRef.current = handleRepoHoverStart;
  }, [handleRepoHoverStart]);

  return {
    closeHoverPreview,
    desktopHoverEnabled,
    handleRepoHoverEnd,
    handleRepoHoverStart,
    hoverPreview,
    hoverPreviewDiagram,
    hoverPreviewStatus,
  };
}
