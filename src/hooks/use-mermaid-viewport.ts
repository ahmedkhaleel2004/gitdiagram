"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";

import {
  clampViewState,
  getDefaultDiagramScale,
  getDiagramFontSize,
  formatZoomPercent,
  getDeskOpening,
  getSvgDimensions,
  getTopNodeCenterX,
  getViewerOpeningScale,
  getViewerZoomLimits,
  nextZoomStop,
  type ViewState,
} from "~/components/mermaid-diagram-helpers";

import { carvedGeometryOf } from "~/components/mermaid-diagram-carved";
import {
  bestCropOf,
  CANVAS_PAD,
  carvedCrop,
} from "~/components/mermaid-diagram-carving";
import { openingWindow } from "~/components/mermaid-diagram-layout";
import { useDiagramPointerGestures } from "~/hooks/use-diagram-pointer-gestures";
import { useDiagramWheelGestures } from "~/hooks/use-diagram-wheel-gestures";

const ZOOM_LABEL_UPDATE_INTERVAL_MS = 100;
// How long the drawing must sit still before it is drawn again sharp.
const REST_MS = 140;
// A diagram opened readable starts this far below the keys over its top
// (the zoom toolbar in the page: 12px + 40px tall).
const READABLE_TOP_GAP = 24;

interface UseMermaidViewportOptions {
  fitPadding: number;
  fitToContainer: boolean;
  onRenderComplete?: () => void;
  renderVersion: number;
  zoomingEnabled: boolean;
  /** Open at Fit (the whole diagram), not at a readable size. */
  openWhole?: boolean;
  /**
   * Opened readable (too big to read whole), the share of its own size it
   * opens at: 1 in the page; a little less full screen on a phone, so more
   * of the flow shows around its entry.
   */
  openingSize?: number;
  /** In the page: a plain wheel scrolls it, fingers scroll it. */
  inPage?: boolean;
  /** Hears a plain wheel the viewer let through to the page. */
  onPlainWheel?: () => void;
  /** Room the viewer's keys take at its top or bottom: a fit avoids it. */
  toolbarInset?: Inset;
  /** Full-height phone sheet: top/bottom have blur bands, only sides fade. */
  fullHeight?: boolean;
  /** Hears the first move the reader makes (a drag, a zoom, a key). */
  onFirstMove?: () => void;
}

export interface ZoomReadout {
  label: string;
  canZoomIn: boolean;
  canZoomOut: boolean;
  /** At the whole diagram's size (Fit). */
  whole: boolean;
  /** At the diagram's own size (100%). */
  actual: boolean;
}

const INITIAL_ZOOM: ZoomReadout = {
  label: "100%",
  canZoomIn: true,
  canZoomOut: true,
  whole: false,
  actual: false,
};

function readZoom(viewState: ViewState | null): ZoomReadout {
  if (!viewState) return INITIAL_ZOOM;
  const limits = getViewerZoomLimits(viewState.fitScale);
  return {
    label: formatZoomPercent(viewState.scale),
    canZoomIn: viewState.scale < limits.max * 0.999,
    canZoomOut: viewState.scale > limits.min * 1.001,
    whole:
      Math.abs(viewState.scale - Math.min(viewState.fitScale, 1)) <
      viewState.scale * 0.005,
    actual: Math.abs(viewState.scale - 1) < 0.005,
  };
}

function sameZoomFlags(a: ZoomReadout, b: ZoomReadout) {
  return (
    a.canZoomIn === b.canZoomIn &&
    a.canZoomOut === b.canZoomOut &&
    a.whole === b.whole &&
    a.actual === b.actual
  );
}

function sameZoom(a: ZoomReadout, b: ZoomReadout) {
  return a.label === b.label && sameZoomFlags(a, b);
}

/** What the overview map draws its window from. */
export interface ViewWindow {
  view: ViewState;
  width: number;
  height: number;
}

interface ViewportBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

function applyViewState(
  diagramElement: HTMLDivElement | null,
  viewState: ViewState | null,
  options?: {
    edgesElement?: HTMLElement | null;
    edgeLeftElement?: HTMLElement | null;
    edgeRightElement?: HTMLElement | null;
    bounds?: { width: number; height: number } | null;
    fullHeight?: boolean;
    scaleChanged?: boolean;
    moving?: boolean;
  },
) {
  if (!diagramElement) return;

  if (!viewState) {
    diagramElement.style.removeProperty("left");
    diagramElement.style.removeProperty("position");
    diagramElement.style.removeProperty("top");
    diagramElement.style.removeProperty("transform");
    diagramElement.style.removeProperty("transform-origin");
    diagramElement.style.removeProperty("will-change");
    const target = options?.edgesElement ?? diagramElement.parentElement;
    if (target) delete target.dataset.more;
    if (options?.edgeLeftElement) delete options.edgeLeftElement.dataset.more;
    if (options?.edgeRightElement) delete options.edgeRightElement.dataset.more;
    return;
  }

  if (diagramElement.style.position !== "absolute") {
    diagramElement.style.left = "0";
    diagramElement.style.position = "absolute";
    diagramElement.style.top = "0";
    diagramElement.style.transformOrigin = "0 0";
  }
  // Moving, the drawing is its own layer (translate3d) and the compositor
  // slides and stretches it. At rest it is a flat transform, drawn into the
  // page at the zoom it shows: iPhone Safari keeps a layer's pixels at the
  // size they were first drawn, so a layer zoomed to 400% reads blurred.
  diagramElement.style.transform = options?.moving
    ? `translate3d(${viewState.x}px, ${viewState.y}px, 0) scale(${viewState.scale})`
    : `translate(${viewState.x}px, ${viewState.y}px) scale(${viewState.scale})`;
  const sizeSource = options?.bounds ?? diagramElement.parentElement;
  if (options?.edgeLeftElement || options?.edgeRightElement) {
    markSideOverflow(
      options.edgeLeftElement ?? null,
      options.edgeRightElement ?? null,
      viewState,
      sizeSource,
    );
  } else {
    markOverflow(
      options?.edgesElement ?? diagramElement.parentElement,
      viewState,
      sizeSource,
      Boolean(options?.fullHeight),
    );
  }
  if (options?.scaleChanged !== false && diagramElement.childElementCount > 1) {
    scaleMarks(diagramElement, viewState.scale);
  }
}

/**
 * Marks that keep their size on screen at any zoom (a picked key's ring and
 * offer) learn the zoom: few, so it is set on each, never inherited.
 */
function scaleMarks(diagramElement: HTMLElement, scale: number) {
  for (const mark of diagramElement.querySelectorAll<HTMLElement>(
    ":scope > [data-view-scale]",
  ))
    mark.style.setProperty("--view-scale", String(scale));
}

/**
 * Marks the viewer's sides the drawing runs on past (data-more: l r t b),
 * so those edges fade instead of cutting keys off hard.
 */
function markOverflow(
  target: HTMLElement | null,
  view: ViewState,
  sizeSource: { width: number; height: number } | HTMLElement | null,
  fullHeight = false,
) {
  if (!target || !sizeSource) return;
  const width =
    "clientWidth" in sizeSource ? sizeSource.clientWidth : sizeSource.width;
  const height =
    "clientHeight" in sizeSource ? sizeSource.clientHeight : sizeSource.height;
  const right = view.x + view.width * view.scale;
  // The canvas's own margin (CANVAS_PAD) is empty: past it, keys are cut.
  const pad = CANVAS_PAD * view.scale;
  let more = "";
  if (view.x + pad < -1) more = "l";
  if (right - pad > width + 1) more = more ? `${more} r` : "r";
  if (!fullHeight) {
    const bottom = view.y + view.height * view.scale;
    if (view.y + pad < -1) more = more ? `${more} t` : "t";
    if (bottom - pad > height + 1) more = more ? `${more} b` : "b";
  }
  if (target.dataset.more !== more) target.dataset.more = more;
}

/**
 * Full-height phone sheet: toggles each 18px side fade strip independently so
 * no full-screen overlap compositor layer is allocated for side fades.
 */
function markSideOverflow(
  leftEl: HTMLElement | null,
  rightEl: HTMLElement | null,
  view: ViewState,
  sizeSource: { width: number; height: number } | HTMLElement | null,
) {
  if (!sizeSource) return;
  const width =
    "clientWidth" in sizeSource ? sizeSource.clientWidth : sizeSource.width;
  const right = view.x + view.width * view.scale;
  const pad = CANVAS_PAD * view.scale;
  const moreL = view.x + pad < -1 ? "true" : "false";
  const moreR = right - pad > width + 1 ? "true" : "false";
  if (leftEl && leftEl.dataset.more !== moreL) leftEl.dataset.more = moreL;
  if (rightEl && rightEl.dataset.more !== moreR) rightEl.dataset.more = moreR;
}

interface DiagramContent {
  element: HTMLElement | SVGSVGElement;
  /** Drawn by the carved renderer (a sized canvas), or Mermaid's own SVG. */
  carved: boolean;
  width: number;
  height: number;
}

/**
 * What the viewer pans and zooms: the carved canvas
 * (mermaid-diagram-carved.tsx), which states its own size, or an SVG.
 */
function getDiagramContent(
  diagramElement: HTMLDivElement | null,
): DiagramContent | null {
  const canvas = diagramElement?.querySelector<HTMLElement>(
    "[data-diagram-canvas]",
  );
  if (canvas) {
    const width = Number(canvas.dataset.width);
    const height = Number(canvas.dataset.height);
    if (!(width > 0 && height > 0)) return null;
    return { element: canvas, carved: true, width, height };
  }
  const svgElement = diagramElement?.querySelector("svg");
  if (!(svgElement instanceof SVGSVGElement)) return null;
  return {
    element: svgElement,
    carved: false,
    ...getSvgDimensions(svgElement),
  };
}

/** The typical text size in the content's own units. */
function getContentFontSize(content: DiagramContent) {
  if (content.carved) {
    const size = Number(
      (content.element as HTMLElement).dataset.fontSize ?? Number.NaN,
    );
    if (size > 0) return size;
  }
  return getDiagramFontSize(content.element as SVGSVGElement);
}

/** Where the flow starts, horizontally, in the content's own units. */
function getContentTopX(content: DiagramContent) {
  if (content.carved) {
    const x = Number((content.element as HTMLElement).dataset.topX);
    return Number.isFinite(x) ? x : null;
  }
  return getTopNodeCenterX(content.element as SVGSVGElement, content.width);
}

/**
 * The phone's crop over the carved canvas (bestCrop in
 * mermaid-diagram-carving.ts), from the keys as the page lays them out.
 */
function bestCrop(
  canvas: HTMLElement,
  w: number,
  h: number,
  width: number,
  height: number,
) {
  const geometry = carvedGeometryOf(canvas);
  if (geometry) return carvedCrop(geometry, w, h);
  const keys = [...canvas.querySelectorAll<HTMLElement>("[data-depth]")].map(
    (key) => ({
      x: key.offsetLeft,
      y: key.offsetTop,
      w: key.offsetWidth,
      h: key.offsetHeight,
      entry: key.dataset.depth === "0",
    }),
  );
  return bestCropOf(keys, w, h, width, height);
}

/** The smallest a phone shows the drawing in the page before it crops. */
const PHONE_READING_SCALE = 0.55;

/** Sizes content for reading in the page (no viewer): `scale` of its own size. */
function sizeForReading(
  diagramElement: HTMLDivElement,
  content: DiagramContent,
  scale: number | null,
) {
  if (!content.carved) {
    const svg = content.element as SVGSVGElement;
    const factor = scale ?? 1;
    svg.style.width = `${content.width * factor}px`;
    svg.style.height = `${content.height * factor}px`;
    return;
  }
  // The canvas keeps its own size (its keys and text are laid out for it);
  // reading scales it as a picture, and the wrapper takes the scaled room.
  const canvas = content.element as HTMLElement;
  if (scale === null) {
    canvas.style.removeProperty("transform");
    canvas.style.removeProperty("transform-origin");
    diagramElement.style.removeProperty("width");
    diagramElement.style.removeProperty("height");
    return;
  }
  canvas.style.transform = scale === 1 ? "" : `scale(${scale})`;
  canvas.style.transformOrigin = "0 0";
  diagramElement.style.width = `${content.width * scale}px`;
  diagramElement.style.height = `${content.height * scale}px`;
}

function getViewportBounds(element: HTMLDivElement) {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left + element.clientLeft,
    top: rect.top + element.clientTop,
    width: element.clientWidth || rect.width,
    height: element.clientHeight || rect.height,
  };
}

/**
 * Where the drawing may be while fingers pinch it: it stays under them.
 * Anywhere inside the viewer, or past its edge as long as it still reaches
 * the viewer's middle; it settles back (settleView) when they lift.
 * Clamped as usual instead, the drawing would jump away from the fingers
 * (the viewer opened by a pinch on the page's drawing jumped as it opened).
 */
function clampWithinViewer(view: Parameters<typeof clampViewState>[0]) {
  const along = (next: number, container: number, size: number) =>
    Math.min(
      Math.max(next, Math.min(0, container / 2 - size)),
      Math.max(container - size, container / 2),
    );
  return {
    x: along(
      view.nextX,
      view.containerWidth,
      view.contentWidth * view.nextScale,
    ),
    y: along(
      view.nextY,
      view.containerHeight,
      view.contentHeight * view.nextScale,
    ),
  };
}

type Inset = { top: number; bottom: number };
const NO_INSET: Inset = { top: 0, bottom: 0 };

function getFitScale(
  bounds: { width: number; height: number },
  content: { width: number; height: number },
  padding: number,
  inset: Inset = NO_INSET,
) {
  return Math.min(
    Math.max(bounds.width - padding * 2, 1) / content.width,
    Math.max(bounds.height - padding * 2 - inset.top - inset.bottom, 1) /
      content.height,
  );
}

export function useMermaidViewport({
  fitPadding,
  fitToContainer,
  onRenderComplete,
  renderVersion,
  zoomingEnabled,
  openWhole = false,
  openingSize = 1,
  inPage = false,
  onPlainWheel,
  toolbarInset = NO_INSET,
  fullHeight = false,
  onFirstMove,
}: UseMermaidViewportOptions) {
  const insetTop = zoomingEnabled ? toolbarInset.top : 0;
  const insetBottom = zoomingEnabled ? toolbarInset.bottom : 0;
  // A tap in the page opens directly on this tile instead of fitting the
  // entry, then moving the whole canvas again on the next frame.
  const openingTileRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<HTMLDivElement>(null);
  const interactionLayerRef = useRef<HTMLDivElement>(null);
  const edgesRef = useRef<HTMLSpanElement>(null);
  const edgeLeftRef = useRef<HTMLSpanElement>(null);
  const edgeRightRef = useRef<HTMLSpanElement>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const boundsRef = useRef<ViewportBounds | null>(null);
  const boundsFreshAtRef = useRef(0);
  const lastAppliedScaleRef = useRef<number | null>(null);
  const viewStateRef = useRef<ViewState | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const animationTargetRef = useRef<ViewState | null>(null);
  const viewStateFrameRef = useRef<number | null>(null);
  const pendingZoomLabelRef = useRef<ViewState | null>(null);
  const zoomLabelTimeoutRef = useRef<number | null>(null);
  const zoomStateSyncTimeoutRef = useRef<number | null>(null);
  const lastZoomLabelUpdateRef = useRef(0);
  const zoomFlagsRef = useRef<ZoomReadout>(INITIAL_ZOOM);
  const userInteractedRef = useRef(false);
  const completedRenderVersionRef = useRef(0);
  // The zoom the viewer opened at: a stop for + and −, and where Reset goes.
  const openingScaleRef = useRef<number | null>(null);
  const [zoom, setZoom] = useState<ZoomReadout>(INITIAL_ZOOM);
  const [isPanZoomReady, setIsPanZoomReady] = useState(false);
  // The overview map follows every move, outside React (see watchView).
  const viewListenerRef = useRef<((window: ViewWindow | null) => void) | null>(
    null,
  );
  const movedRef = useRef(false);
  // The latest listener, read when a move happens (outside render).
  const firstMoveRef = useRef(onFirstMove);
  useEffect(() => {
    firstMoveRef.current = onFirstMove;
  });
  // Read when a view is applied, not a reason to make `apply` anew: a new
  // one starts the whole drawing over (prepareForRender hangs off it), and
  // opening the viewer flips this.
  const fullHeightRef = useRef(fullHeight);
  useLayoutEffect(() => {
    fullHeightRef.current = fullHeight;
  }, [fullHeight]);

  const readBounds = useCallback(
    (element: HTMLDivElement, fresh = false): ViewportBounds => {
      if (fresh || !boundsRef.current) {
        boundsRef.current = getViewportBounds(element);
        boundsFreshAtRef.current = performance.now();
      }
      return boundsRef.current;
    },
    [],
  );

  /** Applies a view to the drawing and tells the overview map. */
  const apply = useCallback(
    (nextView: ViewState | null, moving = false) => {
      const layer = interactionLayerRef.current;
      const bounds =
        nextView && layer ? readBounds(layer, false) : boundsRef.current;
      const scaleChanged =
        nextView === null || nextView.scale !== lastAppliedScaleRef.current;
      lastAppliedScaleRef.current = nextView ? nextView.scale : null;
      applyViewState(diagramRef.current, nextView, {
        edgesElement: edgesRef.current,
        edgeLeftElement: edgeLeftRef.current,
        edgeRightElement: edgeRightRef.current,
        bounds,
        fullHeight: fullHeightRef.current,
        scaleChanged,
        moving,
      });
      const listener = viewListenerRef.current;
      if (!listener) return;
      if (!nextView || !layer || !bounds) {
        listener(null);
        return;
      }
      listener({ view: nextView, width: bounds.width, height: bounds.height });
    },
    [readBounds],
  );
  /** Hands each view to `listener` (the overview map), from now on. */
  const watchView = useCallback(
    (listener: ((window: ViewWindow | null) => void) | null) => {
      viewListenerRef.current = listener;
      if (listener) apply(viewStateRef.current);
    },
    [apply],
  );
  /** The reader moved the view: their own move, not an opening or a fit. */
  const markMoved = useCallback(() => {
    userInteractedRef.current = true;
    if (movedRef.current) return;
    movedRef.current = true;
    firstMoveRef.current?.();
  }, []);

  const reportRenderComplete = useEffectEvent(() => {
    onRenderComplete?.();
  });

  const writeZoomReadoutText = useCallback((label: string) => {
    const element = zoomReadoutRef.current;
    if (!element) return;
    const first = element.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      if (first.nodeValue !== label) first.nodeValue = label;
    } else if (element.textContent !== label) {
      element.textContent = label;
    }
  }, []);

  const updateZoomLabel = useCallback(
    (nextView: ViewState | null, domOnly = false) => {
      lastZoomLabelUpdateRef.current = Date.now();
      const nextZoom = readZoom(nextView);
      writeZoomReadoutText(nextZoom.label);
      if (
        domOnly &&
        zoomReadoutRef.current &&
        sameZoomFlags(zoomFlagsRef.current, nextZoom)
      ) {
        return;
      }
      zoomFlagsRef.current = nextZoom;
      setZoom((currentZoom) =>
        sameZoom(currentZoom, nextZoom) ? currentZoom : nextZoom,
      );
    },
    [writeZoomReadoutText],
  );

  const cancelPendingZoomLabel = useCallback(() => {
    if (zoomLabelTimeoutRef.current !== null) {
      window.clearTimeout(zoomLabelTimeoutRef.current);
      zoomLabelTimeoutRef.current = null;
    }
    if (zoomStateSyncTimeoutRef.current !== null) {
      window.clearTimeout(zoomStateSyncTimeoutRef.current);
      zoomStateSyncTimeoutRef.current = null;
    }
    pendingZoomLabelRef.current = null;
  }, []);

  const flushPendingZoomLabel = useCallback(
    (domOnly = false) => {
      if (zoomLabelTimeoutRef.current !== null) {
        window.clearTimeout(zoomLabelTimeoutRef.current);
        zoomLabelTimeoutRef.current = null;
      }
      if (!domOnly && zoomStateSyncTimeoutRef.current !== null) {
        window.clearTimeout(zoomStateSyncTimeoutRef.current);
        zoomStateSyncTimeoutRef.current = null;
      }

      const pendingView = pendingZoomLabelRef.current;
      pendingZoomLabelRef.current = null;
      if (pendingView) {
        updateZoomLabel(pendingView, domOnly);
      } else if (!domOnly && viewStateRef.current) {
        updateZoomLabel(viewStateRef.current, false);
      }
    },
    [updateZoomLabel],
  );

  const scheduleZoomLabel = useCallback(
    (nextView: ViewState) => {
      pendingZoomLabelRef.current = nextView;
      if (zoomStateSyncTimeoutRef.current !== null) {
        window.clearTimeout(zoomStateSyncTimeoutRef.current);
      }
      // Sync React state once continuous zoom input settles (e.g., wheel).
      zoomStateSyncTimeoutRef.current = window.setTimeout(() => {
        zoomStateSyncTimeoutRef.current = null;
        if (viewStateRef.current) updateZoomLabel(viewStateRef.current, false);
      }, 220);

      if (zoomLabelTimeoutRef.current !== null) return;

      const elapsed = Date.now() - lastZoomLabelUpdateRef.current;
      if (elapsed >= ZOOM_LABEL_UPDATE_INTERVAL_MS) {
        flushPendingZoomLabel(true);
        return;
      }

      zoomLabelTimeoutRef.current = window.setTimeout(
        () => flushPendingZoomLabel(true),
        ZOOM_LABEL_UPDATE_INTERVAL_MS - elapsed,
      );
    },
    [flushPendingZoomLabel, updateZoomLabel],
  );

  const setPinching = useCallback((pinching: boolean) => {
    const diagram = diagramRef.current;
    if (!diagram) return;
    // Lock the compositor's raster scale during active pinch so tiles aren't
    // re-rasterized at every intermediate scale step; cleared when fingers lift
    // so the final view rasterizes sharply and frees the hint.
    const next = pinching ? "transform" : "";
    if (diagram.style.willChange !== next) diagram.style.willChange = next;
  }, []);

  const cancelViewStateFrame = useCallback(() => {
    if (viewStateFrameRef.current === null) return;
    cancelAnimationFrame(viewStateFrameRef.current);
    viewStateFrameRef.current = null;
  }, []);

  const cancelViewAnimation = useCallback(() => {
    if (animationFrameRef.current !== null)
      cancelAnimationFrame(animationFrameRef.current);
    animationFrameRef.current = null;
    animationTargetRef.current = null;
  }, []);

  // Once the drawing stops (no finger down, no glide), it is drawn again
  // sharp at the zoom it shows (applyViewState, at rest).
  const restTimerRef = useRef<number | null>(null);
  // Fingers still down (the pointer gestures, set up further on).
  const fingersDownRef = useRef<() => boolean>(() => false);
  const restSoon = useCallback(() => {
    const wait = () => {
      if (restTimerRef.current !== null)
        window.clearTimeout(restTimerRef.current);
      restTimerRef.current = window.setTimeout(() => {
        restTimerRef.current = null;
        if (
          fingersDownRef.current() ||
          animationFrameRef.current !== null ||
          viewStateFrameRef.current !== null
        ) {
          wait();
          return;
        }
        if (viewStateRef.current) apply(viewStateRef.current);
      }, REST_MS);
    };
    wait();
  }, [apply]);
  useEffect(
    () => () => {
      if (restTimerRef.current !== null)
        window.clearTimeout(restTimerRef.current);
    },
    [],
  );
  const applyMoving = useCallback(
    (view: ViewState | null) => {
      apply(view, true);
      restSoon();
    },
    [apply, restSoon],
  );

  const commitViewState = useCallback(
    (nextView: ViewState | null) => {
      cancelViewAnimation();
      cancelViewStateFrame();
      cancelPendingZoomLabel();
      setPinching(false);
      viewStateRef.current = nextView;
      apply(nextView);
      updateZoomLabel(nextView, false);
    },
    [
      apply,
      cancelPendingZoomLabel,
      cancelViewAnimation,
      cancelViewStateFrame,
      setPinching,
      updateZoomLabel,
    ],
  );

  const scheduleViewState = useCallback(
    (nextView: ViewState, updateLabel = false) => {
      viewStateRef.current = nextView;
      if (updateLabel) {
        scheduleZoomLabel(nextView);
      }
      if (viewStateFrameRef.current !== null) return;

      viewStateFrameRef.current = requestAnimationFrame(() => {
        viewStateFrameRef.current = null;
        applyMoving(viewStateRef.current);
      });
    },
    [applyMoving, scheduleZoomLabel],
  );

  const animateViewState = useCallback(
    (target: ViewState) => {
      const from = viewStateRef.current;
      if (
        !from ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ) {
        commitViewState(target);
        return;
      }
      cancelViewAnimation();
      cancelViewStateFrame();
      animationTargetRef.current = target;
      let start: number | null = null;
      const tick = (now: number) => {
        start ??= now;
        const progress = Math.max(0, Math.min((now - start) / 160, 1));
        const eased = 1 - (1 - progress) ** 3;
        const next = {
          ...target,
          x: from.x + (target.x - from.x) * eased,
          y: from.y + (target.y - from.y) * eased,
          scale: from.scale + (target.scale - from.scale) * eased,
        };
        viewStateRef.current = next;
        applyMoving(next);
        scheduleZoomLabel(next);
        if (progress < 1)
          animationFrameRef.current = requestAnimationFrame(tick);
        else commitViewState(target);
      };
      animationFrameRef.current = requestAnimationFrame(tick);
    },
    [
      applyMoving,
      cancelViewAnimation,
      cancelViewStateFrame,
      commitViewState,
      scheduleZoomLabel,
    ],
  );

  const disconnectResizeObserver = useCallback(() => {
    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;
  }, []);

  /**
   * `whole` (the Fit button) shows the entire diagram, never past its own
   * size. Otherwise the opening view. In the page (getDeskOpening): whole
   * when it reads that way, else at its own size on its entry. Full screen
   * on a touch screen: readable, a diagram whose text would be too small
   * fitted whole opens at about its own size on the topmost node (where the
   * flow starts), to pan around from there. `fixedScale` opens the same
   * window on the entry at that zoom instead (the 100% key).
   */
  const fitDiagram = useCallback(
    (animate = false, whole = false, fixedScale?: number) => {
      const containerElement = interactionLayerRef.current;
      const content = getDiagramContent(diagramRef.current);
      if (!(containerElement instanceof HTMLDivElement)) return;
      if (!content) return;

      const bounds = readBounds(containerElement, true);
      const { height, width } = content;
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const inset = { top: insetTop, bottom: insetBottom };
      const fitScale = getFitScale(
        bounds,
        { width, height },
        fitPadding,
        inset,
      );
      const desk =
        zoomingEnabled && inPage && !whole && !openWhole
          ? getDeskOpening(fitScale)
          : null;
      const scale = !zoomingEnabled
        ? fitScale
        : fixedScale !== undefined
          ? fixedScale
          : whole
            ? Math.min(fitScale, 1)
            : openWhole
              ? Math.min(fitScale, 1)
              : desk
                ? desk.scale
                : getViewerOpeningScale(
                    fitScale,
                    getContentFontSize(content),
                    openingSize,
                  );
      if (zoomingEnabled && !whole && fixedScale === undefined)
        openingScaleRef.current = scale;
      // Whole in view: centred in the room the keys leave.
      const top = inset.top + READABLE_TOP_GAP;
      const geometry = content.carved
        ? carvedGeometryOf(content.element)
        : null;
      // Readable instead: a window on the entry holding as many keys as
      // it can (a drawing of its own, Mermaid's: the topmost node).
      const target = openingTileRef.current;
      const tile = target && geometry?.tiles.find((part) => part.id === target);
      openingTileRef.current = null;
      const opening =
        geometry && !tile
          ? openingWindow(
              geometry,
              CANVAS_PAD,
              bounds.width / scale,
              (bounds.height - top - inset.bottom) / scale,
            )
          : null;
      const position =
        tile && geometry
          ? clampViewState({
              containerHeight: bounds.height,
              containerWidth: bounds.width,
              contentHeight: height,
              contentWidth: width,
              nextScale: scale,
              nextX:
                bounds.width / 2 -
                (tile.x - geometry.bounds.x0 + CANVAS_PAD + tile.w / 2) * scale,
              nextY:
                bounds.height / 2 -
                (tile.y - geometry.bounds.y0 + CANVAS_PAD + tile.h / 2) * scale,
            })
          : scale * height <= bounds.height - inset.top - inset.bottom &&
              scale * width <= bounds.width
            ? {
                x: (bounds.width - width * scale) / 2,
                y:
                  inset.top +
                  (bounds.height - inset.top - inset.bottom - height * scale) /
                    2,
              }
            : clampViewState({
                containerHeight: bounds.height,
                containerWidth: bounds.width,
                contentHeight: height,
                contentWidth: width,
                nextScale: scale,
                nextX: opening
                  ? -opening.x * scale
                  : bounds.width / 2 -
                    (getContentTopX(content) ?? width / 2) * scale,
                nextY: opening ? top - opening.y * scale : top,
              });

      userInteractedRef.current = false;
      if (tile) markMoved();
      (animate ? animateViewState : commitViewState)({
        fitScale,
        height,
        scale,
        width,
        ...position,
      });
    },
    [
      animateViewState,
      commitViewState,
      fitPadding,
      inPage,
      insetBottom,
      insetTop,
      markMoved,
      openWhole,
      openingSize,
      readBounds,
      zoomingEnabled,
    ],
  );

  const scaleDiagramForReading = useCallback(() => {
    const containerElement = interactionLayerRef.current;
    const diagramElement = diagramRef.current;
    const content = getDiagramContent(diagramElement);
    if (!(containerElement instanceof HTMLDivElement)) return;
    if (!diagramElement || !content) return;

    const { width: containerWidth, height: containerHeight } = readBounds(
      containerElement,
      true,
    );
    // On a phone the drawing fills a room most of a screen tall: whole when
    // that reads, otherwise big enough to read, cropped (the room fades at
    // its edges; Explore shows the rest).
    const phoneRoom = containerElement.dataset.phoneRoom !== undefined;
    // The carved canvas is laid out for its own size: shrink it to fit,
    // never blow its text up past the size it was set in.
    const scale = content.carved
      ? phoneRoom
        ? Math.min(
            1,
            Math.max(
              PHONE_READING_SCALE,
              Math.min(
                containerWidth / content.width,
                containerHeight / content.height,
              ),
            ),
          ) || 1
        : Math.min(1, containerWidth / content.width) || 1
      : getDefaultDiagramScale({
          containerWidth,
          contentWidth: content.width,
        });
    sizeForReading(diagramElement, content, scale);
    // A phone's crop opens where it shows the most whole parts, the flow's
    // start among them when it can: never on empty runs of lines.
    if (phoneRoom && content.carved) {
      const best = bestCrop(
        content.element as HTMLElement,
        containerWidth / scale,
        containerHeight / scale,
        content.width,
        content.height,
      );
      containerElement.scrollLeft = best.x * scale;
      containerElement.scrollTop = best.y * scale;
    }
  }, [readBounds]);

  /** Tells marks added since the last move the zoom (see scaleMarks). */
  const syncViewMarks = useCallback(() => {
    const view = viewStateRef.current;
    if (diagramRef.current && view) scaleMarks(diagramRef.current, view.scale);
  }, []);

  const zoomAroundPoint = useCallback(
    (
      scaleFactor: number,
      clientX: number,
      clientY: number,
      animate = false,
    ) => {
      const currentView =
        (animate ? animationTargetRef.current : null) ?? viewStateRef.current;
      const containerElement = interactionLayerRef.current;
      if (!currentView || !(containerElement instanceof HTMLDivElement)) return;

      const bounds = readBounds(containerElement, false);
      const localX = clientX - bounds.left;
      const localY = clientY - bounds.top;
      const { min: minScale, max: maxScale } = getViewerZoomLimits(
        currentView.fitScale,
      );
      const nextScale = Math.min(
        maxScale,
        Math.max(minScale, currentView.scale * scaleFactor),
      );
      const contentX = (localX - currentView.x) / currentView.scale;
      const contentY = (localY - currentView.y) / currentView.scale;
      const clamped = clampViewState({
        containerHeight: bounds.height,
        containerWidth: bounds.width,
        contentHeight: currentView.height,
        contentWidth: currentView.width,
        nextScale,
        nextX: localX - contentX * nextScale,
        nextY: localY - contentY * nextScale,
      });
      const nextView = {
        ...currentView,
        scale: nextScale,
        x: clamped.x,
        y: clamped.y,
      };

      markMoved();
      if (animate) {
        animateViewState(nextView);
      } else {
        scheduleViewState(nextView, true);
      }
    },
    [animateViewState, markMoved, readBounds, scheduleViewState],
  );

  const panBy = useCallback(
    (deltaX: number, deltaY: number) => {
      const currentView = viewStateRef.current;
      const containerElement = interactionLayerRef.current;
      if (!currentView || !(containerElement instanceof HTMLDivElement)) return;

      const bounds = readBounds(containerElement, false);
      const clamped = clampViewState({
        containerHeight: bounds.height,
        containerWidth: bounds.width,
        contentHeight: currentView.height,
        contentWidth: currentView.width,
        nextScale: currentView.scale,
        nextX: currentView.x + deltaX,
        nextY: currentView.y + deltaY,
      });

      markMoved();
      scheduleViewState({
        ...currentView,
        x: clamped.x,
        y: clamped.y,
      });
    },
    [markMoved, readBounds, scheduleViewState],
  );

  const pinchTo = useCallback(
    (
      baseView: ViewState,
      startClientX: number,
      startClientY: number,
      clientX: number,
      clientY: number,
      scaleFactor: number,
    ) => {
      const containerElement = interactionLayerRef.current;
      if (!(containerElement instanceof HTMLDivElement)) return null;

      const bounds = readBounds(containerElement, false);
      const localStartX = startClientX - bounds.left;
      const localStartY = startClientY - bounds.top;
      const localX = clientX - bounds.left;
      const localY = clientY - bounds.top;
      const { min: minScale, max: maxScale } = getViewerZoomLimits(
        baseView.fitScale,
      );
      const nextScale = Math.min(
        maxScale,
        Math.max(minScale, baseView.scale * scaleFactor),
      );
      const contentX = (localStartX - baseView.x) / baseView.scale;
      const contentY = (localStartY - baseView.y) / baseView.scale;
      const clamped = clampWithinViewer({
        containerHeight: bounds.height,
        containerWidth: bounds.width,
        contentHeight: baseView.height,
        contentWidth: baseView.width,
        nextScale,
        nextX: localX - contentX * nextScale,
        nextY: localY - contentY * nextScale,
      });
      const nextView = {
        ...baseView,
        scale: nextScale,
        x: clamped.x,
        y: clamped.y,
      };

      markMoved();
      scheduleViewState(nextView, true);
      return nextView;
    },
    [markMoved, readBounds, scheduleViewState],
  );

  /**
   * Shows the diagram where `rect` (in the window) was: the viewer opened
   * from a pinch on the page's drawing starts exactly under the fingers.
   */
  const placeAt = useCallback(
    (rect: { left: number; top: number; width: number }) => {
      const containerElement = interactionLayerRef.current;
      const content = getDiagramContent(diagramRef.current);
      const currentView = viewStateRef.current;
      if (!(containerElement instanceof HTMLDivElement)) return;
      if (!content || !currentView || !(rect.width > 0)) return;
      const bounds = readBounds(containerElement, true);
      const limits = getViewerZoomLimits(currentView.fitScale);
      const scale = Math.min(
        limits.max,
        Math.max(limits.min, rect.width / content.width),
      );
      const position = clampWithinViewer({
        containerHeight: bounds.height,
        containerWidth: bounds.width,
        contentHeight: content.height,
        contentWidth: content.width,
        nextScale: scale,
        nextX: rect.left - bounds.left,
        nextY: rect.top - bounds.top,
      });
      markMoved();
      commitViewState({ ...currentView, scale, ...position });
    },
    [commitViewState, markMoved, readBounds],
  );

  /** After a pinch: back inside the viewer's usual bounds, gently. */
  const settleView = useCallback(() => {
    const containerElement = interactionLayerRef.current;
    const currentView = viewStateRef.current;
    if (!(containerElement instanceof HTMLDivElement) || !currentView) return;
    const bounds = readBounds(containerElement, false);
    const settled = clampViewState({
      containerHeight: bounds.height,
      containerWidth: bounds.width,
      contentHeight: currentView.height,
      contentWidth: currentView.width,
      nextScale: currentView.scale,
      nextX: currentView.x,
      nextY: currentView.y,
    });
    if (
      Math.abs(settled.x - currentView.x) < 0.5 &&
      Math.abs(settled.y - currentView.y) < 0.5
    )
      return;
    animateViewState({ ...currentView, ...settled });
  }, [animateViewState, readBounds]);

  const endGesture = useCallback(() => {
    setPinching(false);
    flushPendingZoomLabel(false);
    settleView();
  }, [flushPendingZoomLabel, setPinching, settleView]);

  /** One stop in (1) or out (-1), around the viewer's centre. */
  const stepZoom = useCallback(
    (direction: 1 | -1) => {
      const containerElement = interactionLayerRef.current;
      const currentView = animationTargetRef.current ?? viewStateRef.current;
      if (!(containerElement instanceof HTMLDivElement) || !currentView) return;

      const bounds = readBounds(containerElement, true);
      const target = nextZoomStop(
        currentView.scale,
        direction,
        getViewerZoomLimits(currentView.fitScale),
        [openingScaleRef.current ?? 0, Math.min(currentView.fitScale, 1)],
      );
      zoomAroundPoint(
        target / currentView.scale,
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
        true,
      );
    },
    [readBounds, zoomAroundPoint],
  );

  /**
   * The 100% key: the diagram at its own size. From the whole diagram (or
   * near it) it goes to the window on the entry; from a closer look it
   * zooms in place, around the middle of the view.
   */
  const actualSize = useCallback(() => {
    const containerElement = interactionLayerRef.current;
    const currentView = animationTargetRef.current ?? viewStateRef.current;
    if (!(containerElement instanceof HTMLDivElement) || !currentView) return;
    if (Math.abs(currentView.scale - 1) < 0.005) return;
    markMoved();
    if (currentView.scale <= Math.min(currentView.fitScale, 1) * 1.05) {
      fitDiagram(true, false, 1);
      return;
    }
    const bounds = readBounds(containerElement, true);
    zoomAroundPoint(
      1 / currentView.scale,
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
      true,
    );
  }, [fitDiagram, markMoved, readBounds, zoomAroundPoint]);

  /**
   * Puts a point of the drawing (in its own pixels) in the middle of the
   * view, as near as the edges allow: the overview map's click and drag,
   * and a part picked before the viewer opened.
   */
  const centerOn = useCallback(
    (x: number, y: number, animate = false, scale?: number) => {
      const containerElement = interactionLayerRef.current;
      const currentView =
        (animate ? animationTargetRef.current : null) ?? viewStateRef.current;
      if (!(containerElement instanceof HTMLDivElement) || !currentView) return;
      const bounds = readBounds(containerElement, true);
      const limits = getViewerZoomLimits(currentView.fitScale);
      const nextScale = Math.min(
        limits.max,
        Math.max(limits.min, scale ?? currentView.scale),
      );
      const clamped = clampViewState({
        containerHeight: bounds.height,
        containerWidth: bounds.width,
        contentHeight: currentView.height,
        contentWidth: currentView.width,
        nextScale,
        nextX: bounds.width / 2 - x * nextScale,
        nextY: bounds.height / 2 - y * nextScale,
      });
      const nextView = { ...currentView, scale: nextScale, ...clamped };
      markMoved();
      if (animate) {
        animateViewState(nextView);
      } else {
        cancelViewAnimation();
        scheduleViewState(nextView, true);
      }
    },
    [
      animateViewState,
      cancelViewAnimation,
      markMoved,
      readBounds,
      scheduleViewState,
    ],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        !zoomingEnabled ||
        !isPanZoomReady ||
        event.target !== event.currentTarget ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      switch (event.key) {
        case "+":
        case "=":
          stepZoom(1);
          break;
        case "-":
          stepZoom(-1);
          break;
        case "0":
        case "Home":
          fitDiagram(true, true);
          break;
        case "1":
          actualSize();
          break;
        case "ArrowLeft":
          cancelViewAnimation();
          panBy(40, 0);
          break;
        case "ArrowRight":
          cancelViewAnimation();
          panBy(-40, 0);
          break;
        case "ArrowUp":
          cancelViewAnimation();
          panBy(0, 40);
          break;
        case "ArrowDown":
          cancelViewAnimation();
          panBy(0, -40);
          break;
        default:
          return;
      }
      event.preventDefault();
    },
    [
      actualSize,
      cancelViewAnimation,
      fitDiagram,
      isPanZoomReady,
      panBy,
      stepZoom,
      zoomingEnabled,
    ],
  );

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (zoomingEnabled) {
        event.preventDefault();
      }
    },
    [zoomingEnabled],
  );

  const startPointerGesture = useCallback(() => {
    cancelViewAnimation();
    const layer = interactionLayerRef.current;
    if (layer) readBounds(layer, true);
  }, [cancelViewAnimation, readBounds]);

  const startWheelGesture = useCallback(() => {
    cancelViewAnimation();
    const layer = interactionLayerRef.current;
    if (layer && performance.now() - boundsFreshAtRef.current > 200) {
      readBounds(layer, true);
    }
  }, [cancelViewAnimation, readBounds]);

  const {
    adoptPointers,
    handleClickCapture,
    handleLostPointerCapture,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    resetInteractionState,
    hasActivePointers,
  } = useDiagramPointerGestures({
    enabled: zoomingEnabled && isPanZoomReady,
    touch: !inPage,
    layerRef: interactionLayerRef,
    viewRef: viewStateRef,
    onStart: startPointerGesture,
    onEnd: endGesture,
    onPinchChange: setPinching,
    panBy,
    pinchTo,
  });

  useEffect(() => {
    fingersDownRef.current = hasActivePointers;
  }, [hasActivePointers]);

  useDiagramWheelGestures({
    enabled: zoomingEnabled && isPanZoomReady,
    layerRef: interactionLayerRef,
    onStart: startWheelGesture,
    hasActivePointers,
    panBy,
    zoomAroundPoint,
    scrollsPage: inPage,
    onPlainWheel,
  });

  const resetViewportInteraction = useEffectEvent(() => {
    resetInteractionState();
    cancelViewAnimation();
    setPinching(false);
    flushPendingZoomLabel(false);
  });

  useEffect(() => {
    const reset = () => resetViewportInteraction();
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("blur", reset);
      reset();
    };
  }, []);

  const prepareForRender = useCallback(() => {
    setIsPanZoomReady(false);
    disconnectResizeObserver();
    resetInteractionState();
    userInteractedRef.current = false;
    commitViewState(null);
  }, [commitViewState, disconnectResizeObserver, resetInteractionState]);

  useEffect(() => {
    if (renderVersion === 0) return;

    const containerElement = interactionLayerRef.current;
    const diagramElement = diagramRef.current;
    const content = getDiagramContent(diagramElement);
    if (!(containerElement instanceof HTMLDivElement)) return;
    if (!diagramElement || !content) return;

    disconnectResizeObserver();
    resetInteractionState();
    userInteractedRef.current = false;
    commitViewState(null);

    if (!content.carved) content.element.style.maxWidth = "none";
    sizeForReading(diagramElement, content, content.carved ? null : 1);
    // A phone's crop in the page scrolls the layer (scaleDiagramForReading):
    // the viewer places the drawing itself, from the layer's own corner.
    containerElement.scrollLeft = 0;
    containerElement.scrollTop = 0;

    if (zoomingEnabled || fitToContainer) {
      fitDiagram();
    } else {
      scaleDiagramForReading();
    }

    // Both fit and reading just measured the layer, before writing styles.
    let previousBounds = readBounds(containerElement);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        const bounds = readBounds(containerElement, true);
        if (bounds.width <= 0 || bounds.height <= 0) return;
        if (
          bounds.width === previousBounds.width &&
          bounds.height === previousBounds.height
        )
          return;
        const previous = previousBounds;
        previousBounds = bounds;
        const current = viewStateRef.current;
        if (zoomingEnabled && userInteractedRef.current && current) {
          resetInteractionState();
          const fitScale = getFitScale(bounds, current, fitPadding, {
            top: insetTop,
            bottom: insetBottom,
          });
          const limits = getViewerZoomLimits(fitScale);
          const scale = Math.min(
            limits.max,
            Math.max(limits.min, current.scale),
          );
          const centerX = (previous.width / 2 - current.x) / current.scale;
          const centerY = (previous.height / 2 - current.y) / current.scale;
          const position = clampViewState({
            containerWidth: bounds.width,
            containerHeight: bounds.height,
            contentWidth: current.width,
            contentHeight: current.height,
            nextScale: scale,
            nextX: bounds.width / 2 - centerX * scale,
            nextY: bounds.height / 2 - centerY * scale,
          });
          commitViewState({ ...current, ...position, fitScale, scale });
          return;
        }
        if (zoomingEnabled || fitToContainer) {
          fitDiagram();
        } else {
          scaleDiagramForReading();
        }
      });
      resizeObserverRef.current = resizeObserver;
      resizeObserver.observe(containerElement);
    }

    setIsPanZoomReady(true);
    if (completedRenderVersionRef.current !== renderVersion) {
      completedRenderVersionRef.current = renderVersion;
      reportRenderComplete();
    }

    return () => {
      resizeObserver?.disconnect();
      if (resizeObserverRef.current === resizeObserver) {
        resizeObserverRef.current = null;
      }
    };
  }, [
    commitViewState,
    disconnectResizeObserver,
    fitDiagram,
    fitPadding,
    fitToContainer,
    insetBottom,
    insetTop,
    readBounds,
    renderVersion,
    resetInteractionState,
    scaleDiagramForReading,
    zoomingEnabled,
  ]);

  useEffect(
    () => () => {
      cancelViewAnimation();
      cancelViewStateFrame();
      cancelPendingZoomLabel();
      disconnectResizeObserver();
    },
    [
      cancelPendingZoomLabel,
      cancelViewAnimation,
      cancelViewStateFrame,
      disconnectResizeObserver,
    ],
  );

  return {
    adoptPointers,
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    edgesRef,
    edgeLeftRef,
    edgeRightRef,
    fitDiagram,
    zoom,
    zoomReadoutRef,
    handleDragStart,
    handleKeyDown,
    handleClickCapture,
    handlePointerCancel: handlePointerUp,
    handleLostPointerCapture,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    interactionLayerRef,
    isPanZoomReady,
    placeAt,
    prepareForRender,
    stepZoom,
    actualSize,
    centerOn,
    watchView,
    openingTileRef,
    syncViewMarks,
  };
}
