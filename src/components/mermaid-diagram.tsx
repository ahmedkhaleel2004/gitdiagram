"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import { useTheme } from "next-themes";

import { useTextMeasure } from "~/components/e6/carved-diagram";
import { carveLayout } from "~/components/e6/carved-geometry";
import { Expand, X } from "lucide-react";
import {
  CarvedCanvas,
  canvasSize,
  pickCarveScale,
  TITLE_SIZE,
} from "~/components/mermaid-diagram-carved";
import { MermaidDiagramToolbar } from "~/components/mermaid-diagram-toolbar";
import {
  createHiddenRenderTarget,
  getViewerOpeningScale,
  withDomNodesSerializingSafely,
} from "~/components/mermaid-diagram-helpers";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { extractLayout } from "~/features/diagram/extract-layout";
import {
  buildMermaidConfig,
  MERMAID_SVG_SANITIZE_OPTIONS,
} from "~/features/diagram/mermaid-config";
import {
  enforceSafeMermaidLinks,
  sanitizeMermaidSourceForRender,
} from "~/features/diagram/mermaid-security";
import { useMermaidViewport } from "~/hooks/use-mermaid-viewport";
import { cn } from "~/lib/utils";

import styles from "./mermaid-diagram.module.css";

interface MermaidChartProps {
  chart: string;
  zoomingEnabled?: boolean;
  onRenderError?: (message: string) => void;
  onRenderComplete?: () => void;
  containerClassName?: string;
  diagramClassName?: string;
  backgroundColor?: string;
  fitToContainer?: boolean;
  /**
   * "carved" (the default): E6's raised keys and engraved channels, redrawn
   * from Mermaid's layout. "mermaid": Mermaid's own SVG.
   */
  look?: "carved" | "mermaid";
  /** Where the carved keys take their light from (the page's slab). */
  lampRef?: RefObject<HTMLElement | null>;
  /**
   * Opens the diagram full screen. Given, the page offers it: on a phone the
   * whole diagram is the key (a tap never opens a file you cannot read), and
   * the viewer's keys gain a full-screen key.
   */
  onExpand?: () => void;
  /** Shown full screen (with `zoomingEnabled`): pinch, pan and a Close key. */
  expanded?: boolean;
  onCollapse?: () => void;
  /** What the full-screen viewer is called ("owner/repo"). */
  title?: string;
}

const INTERACTIVE_FIT_PADDING = 24;
// The in-page viewer is as tall as the diagram at its reading size, within
// these bounds (the upper one also stays inside the window: see CSS).
const MIN_FRAME_HEIGHT = 360;
const MAX_FRAME_HEIGHT = 1100;
// Keep in step with .frame (mermaid-diagram.module.css).
const MIN_ROOM_HEIGHT = 480;
const ROOM_PER_WINDOW = 1.25;
// Opened at its own size, the frame leaves this much of the window free.
const IN_VIEW_CLEARANCE = 140;
// The viewer's keys take this much room at its top (in the page) or its
// bottom (full screen), past the fit padding: a fit leaves it clear.
const TOP_KEYS = { top: 40, bottom: 0 };
const BOTTOM_KEYS = { top: 0, bottom: 44 };
const TOOLTIP_DELAY_MS = 350;
const WHEEL_HINT_MS = 1400;
const PREVIEW_FIT_PADDING = 16;
const INTERACTIVE_VIEWER_PROPS = {
  "aria-label": "Interactive diagram viewer",
  role: "region",
  tabIndex: 0,
};
// Only https://github.com links survive enforceSafeMermaidLinks; the carved
// keys are checked again before they become links.
const isGitHubLink = (href: string | null) => {
  if (!href) return false;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && url.hostname === "github.com";
  } catch {
    return false;
  }
};

/** Reads the carved layout off a sanitized, laid-out Mermaid SVG. */
function readCarvedLayout(svg: SVGSVGElement, source: string): CarvedLayout {
  let layout: CarvedLayout;
  try {
    layout = extractLayout(svg, { source });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Couldn't read the diagram's layout: ${reason}`);
  }
  if (!layout.nodes.length)
    throw new Error("Couldn't read the diagram's layout: it has no parts.");
  return {
    ...layout,
    nodes: layout.nodes.map((node) =>
      isGitHubLink(node.href) ? node : { ...node, href: null },
    ),
  };
}

/** A linked key's file in the repository: …/blob/main/src/app.py → src/app.py. */
function repositoryPath(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.hostname !== "github.com") return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length < 5 || (parts[2] !== "blob" && parts[2] !== "tree"))
      return null;
    const path = parts.slice(4).map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
    return path.join("/") + (parts[2] === "tree" ? "/" : "");
  } catch {
    return null;
  }
}

interface PathTip {
  title: string;
  path: string;
  x: number;
  y: number;
  above: boolean;
}

const noSubscription = () => () => {};
/** ⌘ on Apple keyboards, Ctrl elsewhere (and on the server). */
function useZoomModifier() {
  return useSyncExternalStore(
    noSubscription,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}

const MermaidChart = ({
  chart,
  zoomingEnabled = true,
  onRenderError,
  onRenderComplete,
  containerClassName,
  diagramClassName,
  backgroundColor,
  fitToContainer = false,
  look = "carved",
  lampRef,
  onExpand,
  expanded = false,
  onCollapse,
  title,
}: MermaidChartProps) => {
  const carved = look === "carved";
  const viewing = zoomingEnabled || expanded;
  const inPage = zoomingEnabled && !expanded;
  const reportedRenderErrorRef = useRef<string | null>(null);
  const [renderMessage, setRenderMessage] = useState<string | null>(null);
  const [renderVersion, setRenderVersion] = useState(0);
  const [layout, setLayout] = useState<CarvedLayout | null>(null);
  const [width, setWidth] = useState(0);
  const [wheelHint, setWheelHint] = useState(false);
  const zoomModifier = useZoomModifier();
  const wheelHintTimer = useRef<number | null>(null);
  const { resolvedTheme } = useTheme();
  // The carved diagram takes its colours from the page, so a theme change
  // never needs a new Mermaid render.
  const isDark = !carved && resolvedTheme === "dark";
  const fitPadding = viewing
    ? INTERACTIVE_FIT_PADDING
    : fitToContainer
      ? PREVIEW_FIT_PADDING
      : 0;
  const showWheelHint = useCallback(() => {
    setWheelHint(true);
    if (wheelHintTimer.current !== null)
      window.clearTimeout(wheelHintTimer.current);
    wheelHintTimer.current = window.setTimeout(() => {
      wheelHintTimer.current = null;
      setWheelHint(false);
    }, WHEEL_HINT_MS);
  }, []);
  useEffect(
    () => () => {
      if (wheelHintTimer.current !== null)
        window.clearTimeout(wheelHintTimer.current);
    },
    [],
  );
  const {
    adoptPointers,
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    fitDiagram,
    zoom,
    handleClickCapture,
    handleDragStart,
    handleKeyDown,
    handleLostPointerCapture,
    handlePointerCancel,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    interactionLayerRef,
    isPanZoomReady,
    placeAt,
    prepareForRender,
    stepZoom,
  } = useMermaidViewport({
    fitPadding,
    fitToContainer,
    onRenderComplete,
    renderVersion,
    zoomingEnabled: viewing,
    openWhole: expanded,
    inPage,
    onPlainWheel: showWheelHint,
    toolbarInset: expanded ? BOTTOM_KEYS : TOP_KEYS,
  });

  const reportRenderError = useEffectEvent((message: string) => {
    onRenderError?.(message);
  });

  // The width the carving is chosen for. Held while the viewer is open, so
  // zooming and panning never re-carve under the reader. The viewer in the
  // page also has a height to fit: the window's, less room for the keys.
  const [roomHeight, setRoomHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const layer = interactionLayerRef.current;
    if (!carved || !layer) return;
    const update = () => {
      const next = Math.round(layer.clientWidth);
      if (next > 0) setWidth(next);
    };
    if (viewing) {
      setWidth((current) => current || Math.round(layer.clientWidth));
      if (inPage)
        setRoomHeight(
          (current) =>
            current ??
            Math.min(
              MAX_FRAME_HEIGHT,
              Math.max(MIN_ROOM_HEIGHT, window.innerHeight * ROOM_PER_WINDOW),
            ),
        );
      return;
    }
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [carved, inPage, interactionLayerRef, viewing]);

  const measure = useTextMeasure();
  const carveScale = useMemo(
    () =>
      layout && measure && width > 0
        ? pickCarveScale(
            layout,
            measure,
            width - (roomHeight === null ? 0 : fitPadding * 2),
            roomHeight === null
              ? undefined
              : roomHeight - fitPadding * 2 - TOP_KEYS.top,
          )
        : null,
    [fitPadding, layout, measure, roomHeight, width],
  );
  const geometry = useMemo(
    () =>
      layout && measure && carveScale !== null
        ? carveLayout(layout, { scale: carveScale, measure })
        : null,
    [layout, measure, carveScale],
  );
  // The in-page viewer's height: the whole diagram at its width, when it
  // opens whole; otherwise it opens at its own size, in a frame that stays
  // inside the window.
  const frameHeight = useMemo(() => {
    if (!geometry || !(width > 0)) return null;
    const size = canvasSize(geometry);
    const pads = fitPadding * 2 + TOP_KEYS.top;
    const reading = Math.min(1, (width - fitPadding * 2) / size.width);
    const whole = getViewerOpeningScale(reading, TITLE_SIZE) <= reading;
    const height = whole
      ? size.height * reading + pads
      : Math.min(size.height + pads, window.innerHeight - IN_VIEW_CLEARANCE);
    return Math.round(
      Math.min(MAX_FRAME_HEIGHT, Math.max(MIN_FRAME_HEIGHT, height)),
    );
  }, [fitPadding, geometry, width]);
  // On a touch screen the drawing opens the full-screen viewer; it stays
  // mounted there (passive), so fingers that opened it keep their events.
  const explorable =
    Boolean(onExpand) &&
    carved &&
    !zoomingEnabled &&
    !fitToContainer &&
    isPanZoomReady;
  const canExplore = explorable && !viewing;

  // Keys rise once per diagram: for its first carving, not again when a
  // resize re-carves it.
  const [firstCarving, setFirstCarving] = useState<{
    layout: CarvedLayout;
    geometry: NonNullable<typeof geometry>;
  } | null>(null);
  if (geometry && layout && firstCarving?.layout !== layout)
    setFirstCarving({ layout, geometry });
  const rise =
    firstCarving?.layout !== layout || firstCarving.geometry === geometry;
  useLayoutEffect(() => {
    if (geometry) setRenderVersion((currentVersion) => currentVersion + 1);
  }, [geometry]);

  // ───── a linked key's full path, on hover (mouse only) ─────
  const [tip, setTip] = useState<PathTip | null>(null);
  const tipTimer = useRef<number | null>(null);
  const tipShownAt = useRef(0);
  const tipTarget = useRef<Element | null>(null);
  const clearTip = useCallback(() => {
    if (tipTimer.current !== null) window.clearTimeout(tipTimer.current);
    tipTimer.current = null;
    tipTarget.current = null;
    setTip((current) => {
      if (current) tipShownAt.current = Date.now();
      return null;
    });
  }, []);
  useEffect(() => () => clearTip(), [clearTip]);
  const handleTipOver = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || !carved) return;
    const target =
      event.target instanceof Element
        ? event.target.closest("[data-diagram-canvas] a[href]")
        : null;
    if (target === tipTarget.current) return;
    clearTip();
    if (!target || event.buttons !== 0) return;
    const path = repositoryPath(target.getAttribute("href") ?? "");
    const layer = interactionLayerRef.current;
    if (!path || !layer) return;
    tipTarget.current = target;
    const show = () => {
      tipTimer.current = null;
      if (tipTarget.current !== target || !target.isConnected) return;
      const box = target.getBoundingClientRect();
      const frame = layer.getBoundingClientRect();
      const above = box.bottom + 56 > frame.bottom;
      setTip({
        title: target.querySelector("b")?.textContent ?? "",
        path,
        x: Math.min(
          Math.max(box.left + box.width / 2 - frame.left, 16),
          frame.width - 16,
        ),
        y: above ? box.top - frame.top - 8 : box.bottom - frame.top + 8,
        above,
      });
    };
    // Once one is showing, the next follows at once.
    if (Date.now() - tipShownAt.current < 600) show();
    else tipTimer.current = window.setTimeout(show, TOOLTIP_DELAY_MS);
  };

  // ───── a pinch on the page's drawing opens it full screen ─────
  // The second finger opens the viewer with the drawing exactly where it
  // was, and both fingers carry on pinching there.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const handoff = useRef<DOMRect | null>(null);
  const [pinchOpened, setPinchOpened] = useState(false);
  if (pinchOpened && !expanded) setPinchOpened(false);
  const trackTouch = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch") return;
    if (event.type === "pointerup" || event.type === "pointercancel") {
      touches.current.delete(event.pointerId);
      if (!touches.current.size && !expanded) handoff.current = null;
      return;
    }
    if (!canExplore) return;
    if (event.type === "pointermove" && !touches.current.has(event.pointerId))
      return;
    touches.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (event.type !== "pointerdown" || touches.current.size !== 2) return;
    const canvas = diagramRef.current?.querySelector("[data-diagram-canvas]");
    if (!canvas || !onExpand) return;
    handoff.current = canvas.getBoundingClientRect();
    setPinchOpened(true);
    onExpand();
  };
  useEffect(() => {
    const rect = handoff.current;
    if (!expanded || !rect || !isPanZoomReady) return;
    handoff.current = null;
    placeAt(rect);
    adoptPointers(touches.current);
  }, [adoptPointers, expanded, isPanZoomReady, placeAt]);

  // iOS Safari zooms the whole page on a pinch unless its gesture events
  // and two-finger moves are refused. Over the page's drawing one finger
  // still scrolls the page; full screen, nothing behind the sheet moves.
  useEffect(() => {
    const target = expanded
      ? containerRef.current
      : canExplore
        ? interactionLayerRef.current
        : null;
    if (!target) return;
    const refuse = (event: Event) => event.preventDefault();
    const onTouchMove = (event: TouchEvent) => {
      if (event.cancelable && (expanded || event.touches.length > 1))
        event.preventDefault();
    };
    const options = { passive: false };
    for (const type of ["gesturestart", "gesturechange", "gestureend"])
      target.addEventListener(type, refuse, options);
    target.addEventListener("touchmove", onTouchMove, options);
    return () => {
      for (const type of ["gesturestart", "gesturechange", "gestureend"])
        target.removeEventListener(type, refuse);
      target.removeEventListener("touchmove", onTouchMove);
    };
  }, [canExplore, containerRef, expanded, interactionLayerRef]);

  // ───── full screen: a modal sheet of its own ─────
  const closeRef = useRef<HTMLButtonElement>(null);
  const exploreRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const collapse = useEffectEvent(() => onCollapse?.());
  const focusOpener = useCallback(() => {
    (exploreRef.current ?? expandRef.current)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        collapse();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      root.style.overflow = overflow;
      document.removeEventListener("keydown", onKey);
      // Back to the key that opened it.
      requestAnimationFrame(focusOpener);
    };
  }, [expanded, focusOpener]);
  // Tab stays inside the full-screen viewer.
  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!expanded || event.key !== "Tab") return;
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], [tabindex="0"]',
      ),
    ).filter((element) => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  useEffect(() => {
    let cancelled = false;

    const baseConfig = buildMermaidConfig({ isDark, backgroundColor });

    const renderDiagram = async () => {
      const mermaidElement = diagramRef.current;
      if (!(mermaidElement instanceof HTMLDivElement)) return;

      setRenderMessage(null);
      prepareForRender();
      mermaid.initialize(baseConfig);
      mermaidElement.removeAttribute("data-processed");
      const renderTarget = createHiddenRenderTarget(
        Math.round(
          mermaidElement.getBoundingClientRect().width ||
            containerRef.current?.getBoundingClientRect().width ||
            window.innerWidth,
        ),
      );

      try {
        const renderId = `gitdiagram-${Math.random().toString(36).slice(2)}`;
        const safeChart = sanitizeMermaidSourceForRender(chart);
        const { svg, bindFunctions } = await withDomNodesSerializingSafely(() =>
          mermaid.render(renderId, safeChart, renderTarget),
        );
        if (cancelled) return;

        if (carved) {
          // Lay the sanitized SVG out where nobody sees it, read the carved
          // layout off it, and draw that instead.
          const stage = document.createElement("div");
          renderTarget.append(stage);
          stage.innerHTML = DOMPurify.sanitize(
            svg,
            MERMAID_SVG_SANITIZE_OPTIONS,
          );
          enforceSafeMermaidLinks(stage);
          const svgElement = stage.querySelector("svg");
          if (!(svgElement instanceof SVGSVGElement))
            throw new Error("Mermaid returned no SVG.");
          const nextLayout = readCarvedLayout(svgElement, safeChart);
          setLayout(nextLayout);
          return;
        }

        mermaidElement.textContent = "";
        mermaidElement.innerHTML = DOMPurify.sanitize(
          svg,
          MERMAID_SVG_SANITIZE_OPTIONS,
        );
        enforceSafeMermaidLinks(mermaidElement);
        bindFunctions?.(mermaidElement);
        setRenderVersion((currentVersion) => currentVersion + 1);
      } catch (error) {
        if (cancelled) return;
        console.error("Mermaid render failed:", error);
        const message =
          error instanceof Error
            ? error.message
            : "Unknown Mermaid render error.";
        setRenderMessage(`Mermaid render failed: ${message}`);
        const reportKey = `${chart}::${message}`;
        if (reportedRenderErrorRef.current !== reportKey) {
          reportedRenderErrorRef.current = reportKey;
          reportRenderError(message);
        }
      } finally {
        renderTarget.remove();
      }
    };

    void renderDiagram();

    return () => {
      cancelled = true;
      disconnectResizeObserver();
    };
  }, [
    backgroundColor,
    carved,
    chart,
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    isDark,
    prepareForRender,
  ]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "w-full p-4",
        inPage && styles.frame,
        !carved && inPage && "h-[70vh] max-h-[52rem] min-h-[22rem]",
        containerClassName,
        expanded && styles.expanded,
      )}
      style={
        inPage && carved && frameHeight
          ? ({ "--frame-h": `${frameHeight}px` } as CSSProperties)
          : undefined
      }
      data-look={look}
      data-zooming={viewing}
      data-expanded={expanded || undefined}
      data-pinch-opened={(expanded && pinchOpened) || undefined}
      {...(expanded
        ? {
            role: "dialog",
            "aria-modal": true,
            "aria-label": title ? `${title} diagram` : "Diagram",
          }
        : {})}
      onKeyDown={trapFocus}
    >
      {expanded && (
        <div className={styles.expandedBar}>
          <p className={styles.expandedTitle}>
            <span>Architecture diagram</span>
            {title && <strong>{title}</strong>}
          </p>
          <button
            ref={closeRef}
            type="button"
            className={`e6-key-quiet ${styles.close}`}
            onClick={onCollapse}
          >
            <X size={17} strokeWidth={2.2} aria-hidden="true" />
            Close
          </button>
        </div>
      )}
      {renderMessage && (
        <p
          className="mb-3 rounded-xl px-3.5 py-2.5 font-mono text-[12px] leading-5 text-[var(--e6-danger)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--e6-danger)_30%,transparent)]"
          data-render-error=""
        >
          {renderMessage}
        </p>
      )}
      <div
        ref={interactionLayerRef}
        {...(viewing ? INTERACTIVE_VIEWER_PROPS : {})}
        onKeyDown={handleKeyDown}
        className={cn(
          "relative h-full",
          viewing && !inPage
            ? "touch-none"
            : // Fingers scroll the page over the drawing. Where a pinch can
              // open the viewer it is the diagram's, never the page's.
              onExpand && carved && !zoomingEnabled && !fitToContainer
              ? "touch-pan-x touch-pan-y"
              : "touch-pan-x touch-pan-y touch-pinch-zoom",
          (viewing || fitToContainer) && "overflow-hidden",
          viewing &&
            "cursor-grab select-none data-[dragging=true]:cursor-grabbing [&_*]:select-none",
          viewing &&
            !carved &&
            "rounded-xl border border-black/12 bg-white/30 dark:border-white/12 dark:bg-white/[0.03]",
        )}
        data-diagram-viewer=""
        onClickCapture={handleClickCapture}
        onDragStart={handleDragStart}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerCancel={(event) => {
          clearTip();
          trackTouch(event);
          handlePointerCancel(event);
        }}
        onPointerDown={(event) => {
          clearTip();
          handlePointerDown(event);
          trackTouch(event);
        }}
        onPointerMove={(event) => {
          trackTouch(event);
          handlePointerMove(event);
        }}
        onPointerUp={(event) => {
          trackTouch(event);
          handlePointerUp(event);
        }}
        onPointerOver={viewing ? handleTipOver : undefined}
        onPointerLeave={viewing ? clearTip : undefined}
        onWheel={tip ? clearTip : undefined}
      >
        {viewing && (
          <MermaidDiagramToolbar
            zoom={zoom}
            isPanZoomReady={isPanZoomReady}
            placement={expanded ? "bottom" : "top"}
            onFit={() => fitDiagram(true, true)}
            onZoomIn={() => stepZoom(1)}
            onZoomOut={() => stepZoom(-1)}
            onExpand={!expanded && onExpand && carved ? onExpand : undefined}
            expandRef={expandRef}
          />
        )}
        <div
          ref={diagramRef}
          className={cn(
            "mermaid text-foreground",
            !isPanZoomReady && "invisible",
            carved
              ? !viewing && !fitToContainer && "mx-auto"
              : "[&_svg]:mx-auto [&_svg]:block [&_svg]:max-w-full [&_svg]:overflow-visible",
            !carved && viewing && "[&_svg]:h-auto [&_svg]:w-auto",
            !carved && !viewing && "[&_svg]:h-auto",
            diagramClassName,
          )}
        >
          {carved && geometry && (
            <CarvedCanvas geometry={geometry} rise={rise} lamp={lampRef} />
          )}
        </div>
        {tip && (
          <span
            className={styles.pathTip}
            data-above={tip.above}
            style={{ left: tip.x, top: tip.y }}
            aria-hidden="true"
          >
            {tip.title && <b>{tip.title}</b>}
            <code>{tip.path}</code>
          </span>
        )}
        {inPage && (
          <span
            className={styles.wheelHint}
            data-visible={wheelHint}
            aria-hidden="true"
          >
            Hold {zoomModifier} and scroll to zoom
          </span>
        )}
        {explorable && (
          // The whole drawing is a target too: a tap on a part too small to
          // read never opens its file by mistake.
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className={styles.exploreArea}
            data-passive={!canExplore || undefined}
            onClick={canExplore ? onExpand : undefined}
          />
        )}
      </div>
      {canExplore && (
        <button
          ref={exploreRef}
          type="button"
          className={styles.explore}
          data-explore-key=""
          aria-label="Explore the diagram full screen"
          onClick={onExpand}
        >
          <Expand size={15} strokeWidth={2.2} aria-hidden="true" />
          <span>Explore</span>
          <small>Pinch, pan, open files</small>
        </button>
      )}
    </div>
  );
};

export default MermaidChart;
