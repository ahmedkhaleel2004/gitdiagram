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
  type HoverPreviewState,
  type HoverPreviewStatus,
  type PreviewRowBounds,
} from "~/components/browse-catalog-shared";

function preloadBrowseDiagramPreviewChart() {
  void import("~/components/browse-diagram-preview").then((module) =>
    module.preloadCarvedPreview(),
  );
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
function measureRow(row: Element): PreviewRowBounds {
  const rect = row.getBoundingClientRect();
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

/** The preview's place beside a row, read when it opens. */
function anchorBesideRow(row: HTMLElement) {
  const tray = row.closest("[data-browse-tray]");
  const trayRect = tray?.getBoundingClientRect() ?? row.getBoundingClientRect();
  const guardRect = document
    .querySelector("[data-browse-controls]")
    ?.getBoundingClientRect();
  const rows = tray
    ? Array.from(tray.querySelectorAll("tbody > tr"), measureRow)
    : [];

  return getHoverPreviewAnchor({
    guardBottom: guardRect?.bottom ?? 0,
    hovered: measureRow(row),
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
  const [desktopHoverEnabled, setDesktopHoverEnabled] = useState(false);
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(
    null,
  );
  const [hoverPreviewDiagram, setHoverPreviewDiagram] = useState<string | null>(
    null,
  );
  const [hoverPreviewStatus, setHoverPreviewStatus] =
    useState<HoverPreviewStatus>("idle");
  const hoverIntentTimeoutRef = useRef<number | null>(null);
  const hoverRequestControllerRef = useRef<AbortController | null>(null);
  const activeHoverPreviewKeyRef = useRef<string | null>(null);
  /** When the last preview closed: a row hovered soon after opens at once. */
  const lastClosedAtRef = useRef(Number.NEGATIVE_INFINITY);

  const clearHoverIntentTimeout = useCallback(() => {
    if (hoverIntentTimeoutRef.current !== null) {
      window.clearTimeout(hoverIntentTimeoutRef.current);
      hoverIntentTimeoutRef.current = null;
    }
  }, []);

  const closeHoverPreview = useCallback(() => {
    clearHoverIntentTimeout();
    hoverRequestControllerRef.current?.abort();
    hoverRequestControllerRef.current = null;
    if (activeHoverPreviewKeyRef.current !== null) {
      lastClosedAtRef.current = performance.now();
    }
    activeHoverPreviewKeyRef.current = null;
    setHoverPreview(null);
    setHoverPreviewDiagram(null);
    setHoverPreviewStatus("idle");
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
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const mediaQuery = window.matchMedia(HOVER_PREVIEW_MEDIA_QUERY);
    const updateDesktopHoverState = () => {
      setDesktopHoverEnabled(mediaQuery.matches);
    };

    updateDesktopHoverState();
    mediaQuery.addEventListener?.("change", updateDesktopHoverState);

    return () => {
      mediaQuery.removeEventListener?.("change", updateDesktopHoverState);
    };
  }, []);

  useEffect(() => {
    if (desktopHoverEnabled) {
      if (
        initialPreviewDiagrams &&
        Object.keys(initialPreviewDiagrams).length > 0
      ) {
        preloadBrowseDiagramPreviewChart();
      }
      return;
    }

    closeHoverPreview();
  }, [closeHoverPreview, desktopHoverEnabled, initialPreviewDiagrams]);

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

  const loadHoverPreview = useCallback(
    async ({
      key,
      lastSuccessfulAt,
      repo,
      username,
    }: {
      key: string;
      lastSuccessfulAt: string;
      repo: string;
      username: string;
    }) => {
      const cachedDiagram = getCachedDiagramPreview(key);
      if (cachedDiagram) {
        startTransition(() => {
          setHoverPreviewDiagram(cachedDiagram);
          setHoverPreviewStatus("ready");
        });
        return;
      }

      hoverRequestControllerRef.current?.abort();
      const controller = new AbortController();
      hoverRequestControllerRef.current = controller;
      setHoverPreviewDiagram(null);
      setHoverPreviewStatus("loading");

      try {
        const response = await fetch(
          `/api/diagram-preview?username=${encodeURIComponent(username)}&repo=${encodeURIComponent(repo)}&lastSuccessfulAt=${encodeURIComponent(lastSuccessfulAt)}`,
          {
            credentials: "omit",
            method: "GET",
            signal: controller.signal,
          },
        );

        if (!response.ok) {
          throw new Error(`Failed to load preview (${response.status}).`);
        }

        const payload = (await response.json()) as { diagram?: string };
        const diagram = payload.diagram?.trim();
        if (!diagram) {
          throw new Error("Preview diagram missing.");
        }

        cacheDiagramPreview(key, diagram);
        if (activeHoverPreviewKeyRef.current !== key) {
          return;
        }

        startTransition(() => {
          setHoverPreviewDiagram(diagram);
          setHoverPreviewStatus("ready");
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        if (activeHoverPreviewKeyRef.current !== key) {
          return;
        }
        setHoverPreviewDiagram(null);
        setHoverPreviewStatus("error");
      } finally {
        if (hoverRequestControllerRef.current === controller) {
          hoverRequestControllerRef.current = null;
        }
      }
    },
    [],
  );

  const handleRepoHoverStart = useCallback(
    (item: BrowseIndexEntry, row: HTMLElement) => {
      if (!desktopHoverEnabled) {
        return;
      }

      preloadBrowseDiagramPreviewChart();
      clearHoverIntentTimeout();
      const repoLabel = `${item.username}/${item.repo}`;
      const key = `${repoLabel}@${item.lastSuccessfulAt}`;
      const warm =
        performance.now() - lastClosedAtRef.current < HOVER_PREVIEW_WARM_MS;
      hoverIntentTimeoutRef.current = window.setTimeout(
        () => {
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
            return;
          }

          setHoverPreviewDiagram(null);
          setHoverPreviewStatus("loading");
          void loadHoverPreview({
            key,
            lastSuccessfulAt: item.lastSuccessfulAt,
            repo: item.repo,
            username: item.username,
          });
        },
        warm ? 0 : HOVER_PREVIEW_OPEN_DELAY_MS,
      );
    },
    [clearHoverIntentTimeout, desktopHoverEnabled, loadHoverPreview],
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
