"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";

import {
  clampViewState,
  getDefaultDiagramScale,
  getDiagramFontSize,
  getReadableScale,
  getSvgDimensions,
  getTopNodeCenterX,
  getZoomLimits,
  ZOOM_STEP,
  type ViewState,
} from "~/components/mermaid-diagram-helpers";

import { useDiagramPointerGestures } from "~/hooks/use-diagram-pointer-gestures";
import { useDiagramWheelGestures } from "~/hooks/use-diagram-wheel-gestures";

const ZOOM_LABEL_UPDATE_INTERVAL_MS = 100;
// A diagram opened readable starts below the zoom toolbar (12px + 40px tall).
const READABLE_TOP_INSET = 64;

interface UseMermaidViewportOptions {
  fitPadding: number;
  fitToContainer: boolean;
  onRenderComplete?: () => void;
  renderVersion: number;
  zoomingEnabled: boolean;
}

function formatZoom(viewState: ViewState | null) {
  if (!viewState) return "100%";
  return `${Math.round((viewState.scale / viewState.fitScale) * 100)}%`;
}

function applyViewState(
  diagramElement: HTMLDivElement | null,
  viewState: ViewState | null,
) {
  if (!diagramElement) return;

  if (!viewState) {
    diagramElement.style.removeProperty("left");
    diagramElement.style.removeProperty("position");
    diagramElement.style.removeProperty("top");
    diagramElement.style.removeProperty("transform");
    diagramElement.style.removeProperty("transform-origin");
    return;
  }

  diagramElement.style.left = "0";
  diagramElement.style.position = "absolute";
  diagramElement.style.top = "0";
  diagramElement.style.transform = `translate3d(${viewState.x}px, ${viewState.y}px, 0) scale(${viewState.scale})`;
  diagramElement.style.transformOrigin = "0 0";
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

function getFitScale(
  bounds: { width: number; height: number },
  content: { width: number; height: number },
  padding: number,
) {
  return Math.min(
    Math.max(bounds.width - padding * 2, 1) / content.width,
    Math.max(bounds.height - padding * 2, 1) / content.height,
  );
}

export function useMermaidViewport({
  fitPadding,
  fitToContainer,
  onRenderComplete,
  renderVersion,
  zoomingEnabled,
}: UseMermaidViewportOptions) {
  const containerRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<HTMLDivElement>(null);
  const interactionLayerRef = useRef<HTMLDivElement>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const viewStateRef = useRef<ViewState | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const animationTargetRef = useRef<ViewState | null>(null);
  const viewStateFrameRef = useRef<number | null>(null);
  const pendingZoomLabelRef = useRef<ViewState | null>(null);
  const zoomLabelTimeoutRef = useRef<number | null>(null);
  const lastZoomLabelUpdateRef = useRef(0);
  const userInteractedRef = useRef(false);
  const completedRenderVersionRef = useRef(0);
  const [formattedZoom, setFormattedZoom] = useState("100%");
  const [isPanZoomReady, setIsPanZoomReady] = useState(false);

  const reportRenderComplete = useEffectEvent(() => {
    onRenderComplete?.();
  });

  const updateZoomLabel = useCallback((nextView: ViewState | null) => {
    lastZoomLabelUpdateRef.current = Date.now();
    setFormattedZoom((currentZoom) => {
      const nextZoom = formatZoom(nextView);
      return currentZoom === nextZoom ? currentZoom : nextZoom;
    });
  }, []);

  const cancelPendingZoomLabel = useCallback(() => {
    if (zoomLabelTimeoutRef.current !== null) {
      window.clearTimeout(zoomLabelTimeoutRef.current);
      zoomLabelTimeoutRef.current = null;
    }
    pendingZoomLabelRef.current = null;
  }, []);

  const flushPendingZoomLabel = useCallback(() => {
    if (zoomLabelTimeoutRef.current !== null) {
      window.clearTimeout(zoomLabelTimeoutRef.current);
      zoomLabelTimeoutRef.current = null;
    }

    const pendingView = pendingZoomLabelRef.current;
    pendingZoomLabelRef.current = null;
    if (pendingView) {
      updateZoomLabel(pendingView);
    }
  }, [updateZoomLabel]);

  const scheduleZoomLabel = useCallback(
    (nextView: ViewState) => {
      pendingZoomLabelRef.current = nextView;
      if (zoomLabelTimeoutRef.current !== null) return;

      const elapsed = Date.now() - lastZoomLabelUpdateRef.current;
      if (elapsed >= ZOOM_LABEL_UPDATE_INTERVAL_MS) {
        flushPendingZoomLabel();
        return;
      }

      zoomLabelTimeoutRef.current = window.setTimeout(
        flushPendingZoomLabel,
        ZOOM_LABEL_UPDATE_INTERVAL_MS - elapsed,
      );
    },
    [flushPendingZoomLabel],
  );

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

  const commitViewState = useCallback(
    (nextView: ViewState | null) => {
      cancelViewAnimation();
      cancelViewStateFrame();
      cancelPendingZoomLabel();
      viewStateRef.current = nextView;
      applyViewState(diagramRef.current, nextView);
      updateZoomLabel(nextView);
    },
    [
      cancelPendingZoomLabel,
      cancelViewAnimation,
      cancelViewStateFrame,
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
        applyViewState(diagramRef.current, viewStateRef.current);
      });
    },
    [scheduleZoomLabel],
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
        applyViewState(diagramRef.current, next);
        scheduleZoomLabel(next);
        if (progress < 1)
          animationFrameRef.current = requestAnimationFrame(tick);
        else commitViewState(target);
      };
      animationFrameRef.current = requestAnimationFrame(tick);
    },
    [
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
   * `whole` (the Fit button) shows the entire diagram. Otherwise the viewer
   * opens readable: a diagram whose text would be too small when fitted
   * whole opens at a readable size instead, on the topmost node (where the
   * flow starts), to pan around from there.
   */
  const fitDiagram = useCallback(
    (animate = false, whole = false) => {
      const containerElement = interactionLayerRef.current;
      const content = getDiagramContent(diagramRef.current);
      if (!(containerElement instanceof HTMLDivElement)) return;
      if (!content) return;

      const bounds = getViewportBounds(containerElement);
      const { height, width } = content;
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const fitScale = getFitScale(bounds, { width, height }, fitPadding);
      const scale =
        zoomingEnabled && !whole
          ? getReadableScale(fitScale, getContentFontSize(content))
          : fitScale;
      const position =
        scale === fitScale
          ? {
              x: (bounds.width - width * scale) / 2,
              y: (bounds.height - height * scale) / 2,
            }
          : clampViewState({
              containerHeight: bounds.height,
              containerWidth: bounds.width,
              contentHeight: height,
              contentWidth: width,
              nextScale: scale,
              nextX:
                bounds.width / 2 -
                (getContentTopX(content) ?? width / 2) * scale,
              nextY: READABLE_TOP_INSET,
            });

      userInteractedRef.current = false;
      (animate ? animateViewState : commitViewState)({
        fitScale,
        height,
        scale,
        width,
        ...position,
      });
    },
    [animateViewState, commitViewState, fitPadding, zoomingEnabled],
  );

  const scaleDiagramForReading = useCallback(() => {
    const containerElement = interactionLayerRef.current;
    const diagramElement = diagramRef.current;
    const content = getDiagramContent(diagramElement);
    if (!(containerElement instanceof HTMLDivElement)) return;
    if (!diagramElement || !content) return;

    const containerWidth = getViewportBounds(containerElement).width;
    // The carved canvas is laid out for its own size: shrink it to fit,
    // never blow its text up past the size it was set in.
    const scale = content.carved
      ? Math.min(1, containerWidth / content.width) || 1
      : getDefaultDiagramScale({
          containerWidth,
          contentWidth: content.width,
        });
    sizeForReading(diagramElement, content, scale);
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

      const bounds = getViewportBounds(containerElement);
      const localX = clientX - bounds.left;
      const localY = clientY - bounds.top;
      const { min: minScale, max: maxScale } = getZoomLimits(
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

      userInteractedRef.current = true;
      if (animate) {
        animateViewState(nextView);
      } else {
        scheduleViewState(nextView, true);
      }
    },
    [animateViewState, scheduleViewState],
  );

  const panBy = useCallback(
    (deltaX: number, deltaY: number) => {
      const currentView = viewStateRef.current;
      const containerElement = interactionLayerRef.current;
      if (!currentView || !(containerElement instanceof HTMLDivElement)) return;

      const bounds = getViewportBounds(containerElement);
      const clamped = clampViewState({
        containerHeight: bounds.height,
        containerWidth: bounds.width,
        contentHeight: currentView.height,
        contentWidth: currentView.width,
        nextScale: currentView.scale,
        nextX: currentView.x + deltaX,
        nextY: currentView.y + deltaY,
      });

      userInteractedRef.current = true;
      scheduleViewState({
        ...currentView,
        x: clamped.x,
        y: clamped.y,
      });
    },
    [scheduleViewState],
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

      const bounds = getViewportBounds(containerElement);
      const localStartX = startClientX - bounds.left;
      const localStartY = startClientY - bounds.top;
      const localX = clientX - bounds.left;
      const localY = clientY - bounds.top;
      const { min: minScale, max: maxScale } = getZoomLimits(baseView.fitScale);
      const nextScale = Math.min(
        maxScale,
        Math.max(minScale, baseView.scale * scaleFactor),
      );
      const contentX = (localStartX - baseView.x) / baseView.scale;
      const contentY = (localStartY - baseView.y) / baseView.scale;
      const clamped = clampViewState({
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

      userInteractedRef.current = true;
      scheduleViewState(nextView, true);
      return nextView;
    },
    [scheduleViewState],
  );

  const stepZoom = useCallback(
    (scaleFactor: number) => {
      const containerElement = interactionLayerRef.current;
      if (!(containerElement instanceof HTMLDivElement)) return;

      const bounds = getViewportBounds(containerElement);
      zoomAroundPoint(
        scaleFactor,
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
        true,
      );
    },
    [zoomAroundPoint],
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
          stepZoom(ZOOM_STEP);
          break;
        case "-":
          stepZoom(1 / ZOOM_STEP);
          break;
        case "0":
        case "Home":
          fitDiagram(true, true);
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

  const {
    handleClickCapture,
    handleLostPointerCapture,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    resetInteractionState,
    hasActivePointers,
  } = useDiagramPointerGestures({
    enabled: zoomingEnabled && isPanZoomReady,
    layerRef: interactionLayerRef,
    viewRef: viewStateRef,
    onStart: cancelViewAnimation,
    onEnd: flushPendingZoomLabel,
    panBy,
    pinchTo,
  });

  useDiagramWheelGestures({
    enabled: zoomingEnabled && isPanZoomReady,
    layerRef: interactionLayerRef,
    onStart: cancelViewAnimation,
    hasActivePointers,
    panBy,
    zoomAroundPoint,
  });

  const resetViewportInteraction = useEffectEvent(() => {
    resetInteractionState();
    cancelViewAnimation();
    flushPendingZoomLabel();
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

    if (zoomingEnabled || fitToContainer) {
      fitDiagram();
    } else {
      scaleDiagramForReading();
    }

    let previousBounds = getViewportBounds(containerElement);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        const bounds = getViewportBounds(containerElement);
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
          const fitScale = getFitScale(bounds, current, fitPadding);
          const limits = getZoomLimits(fitScale);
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
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    fitDiagram,
    formattedZoom,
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
    prepareForRender,
    stepZoom,
  };
}
