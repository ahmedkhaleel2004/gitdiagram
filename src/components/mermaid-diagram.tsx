"use client";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import { useTheme } from "next-themes";

import { useTextMeasure } from "~/components/e6/carved-diagram";
import { carveLayout } from "~/components/e6/carved-geometry";
import { ZoomIn } from "lucide-react";
import {
  CarvedCanvas,
  canvasSize,
  pickCarveScale,
} from "~/components/mermaid-diagram-carved";
import { MermaidDiagramToolbar } from "~/components/mermaid-diagram-toolbar";
import {
  createHiddenRenderTarget,
  withDomNodesSerializingSafely,
  ZOOM_STEP,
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
   * Opens the zoom viewer. Given, a diagram shown too small to read offers
   * it (on a phone, a tap anywhere on the diagram does).
   */
  onRequestZoom?: () => void;
}

// Below this the keys' text (12.5px) is too small to read in the page.
const READABLE_PAGE_SCALE = 0.62;

const INTERACTIVE_FIT_PADDING = 24;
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
  onRequestZoom,
}: MermaidChartProps) => {
  const carved = look === "carved";
  const reportedRenderErrorRef = useRef<string | null>(null);
  const [renderMessage, setRenderMessage] = useState<string | null>(null);
  const [renderVersion, setRenderVersion] = useState(0);
  const [layout, setLayout] = useState<CarvedLayout | null>(null);
  const [width, setWidth] = useState(0);
  const { resolvedTheme } = useTheme();
  // The carved diagram takes its colours from the page, so a theme change
  // never needs a new Mermaid render.
  const isDark = !carved && resolvedTheme === "dark";
  const fitPadding = zoomingEnabled
    ? INTERACTIVE_FIT_PADDING
    : fitToContainer
      ? PREVIEW_FIT_PADDING
      : 0;
  const {
    containerRef,
    diagramRef,
    disconnectResizeObserver,
    fitDiagram,
    formattedZoom,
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
    prepareForRender,
    stepZoom,
  } = useMermaidViewport({
    fitPadding,
    fitToContainer,
    onRenderComplete,
    renderVersion,
    zoomingEnabled,
  });

  const reportRenderError = useEffectEvent((message: string) => {
    onRenderError?.(message);
  });

  // The width the carving is chosen for. Held while the viewer is open, so
  // zooming and panning never re-carve under the reader.
  useLayoutEffect(() => {
    const layer = interactionLayerRef.current;
    if (!carved || !layer) return;
    const update = () => {
      const next = Math.round(layer.clientWidth);
      if (next > 0) setWidth(next);
    };
    if (zoomingEnabled) {
      setWidth((current) => current || Math.round(layer.clientWidth));
      return;
    }
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [carved, interactionLayerRef, zoomingEnabled]);

  const measure = useTextMeasure();
  const carveScale = useMemo(
    () =>
      layout && measure && width > 0
        ? pickCarveScale(layout, measure, width)
        : null,
    [layout, measure, width],
  );
  const geometry = useMemo(
    () =>
      layout && measure && carveScale !== null
        ? carveLayout(layout, { scale: carveScale, measure })
        : null,
    [layout, measure, carveScale],
  );
  const readingScale = geometry
    ? Math.min(1, width / canvasSize(geometry).width)
    : 1;
  const offerZoom =
    Boolean(onRequestZoom) &&
    carved &&
    !zoomingEnabled &&
    !fitToContainer &&
    isPanZoomReady &&
    readingScale < READABLE_PAGE_SCALE;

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
        zoomingEnabled && "h-[70vh] max-h-[52rem] min-h-[22rem]",
        containerClassName,
      )}
      data-look={look}
      data-zooming={zoomingEnabled}
    >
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
        {...(zoomingEnabled ? INTERACTIVE_VIEWER_PROPS : {})}
        onKeyDown={handleKeyDown}
        className={cn(
          "relative h-full",
          zoomingEnabled
            ? "touch-none"
            : "touch-pan-x touch-pan-y touch-pinch-zoom",
          (zoomingEnabled || fitToContainer) && "overflow-hidden",
          zoomingEnabled &&
            "cursor-grab select-none data-[dragging=true]:cursor-grabbing [&_*]:select-none",
          zoomingEnabled &&
            !carved &&
            "rounded-xl border border-black/12 bg-white/30 dark:border-white/12 dark:bg-white/[0.03]",
        )}
        data-diagram-viewer=""
        onClickCapture={handleClickCapture}
        onDragStart={handleDragStart}
        onLostPointerCapture={handleLostPointerCapture}
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        {zoomingEnabled && (
          <MermaidDiagramToolbar
            formattedZoom={formattedZoom}
            isPanZoomReady={isPanZoomReady}
            onFit={() => fitDiagram(true, true)}
            onZoomIn={() => stepZoom(ZOOM_STEP)}
            onZoomOut={() => stepZoom(1 / ZOOM_STEP)}
          />
        )}
        <div
          ref={diagramRef}
          className={cn(
            "mermaid text-foreground",
            !isPanZoomReady && "invisible",
            carved
              ? !zoomingEnabled && !fitToContainer && "mx-auto"
              : "[&_svg]:mx-auto [&_svg]:block [&_svg]:max-w-full [&_svg]:overflow-visible",
            !carved && zoomingEnabled && "[&_svg]:h-auto [&_svg]:w-auto",
            !carved && !zoomingEnabled && "[&_svg]:h-auto",
            diagramClassName,
          )}
        >
          {carved && geometry && (
            <CarvedCanvas geometry={geometry} rise={rise} lamp={lampRef} />
          )}
        </div>
        {offerZoom && (
          <button
            type="button"
            className={styles.readHint}
            onClick={onRequestZoom}
          >
            <span className={styles.readHintKey}>
              <ZoomIn size={15} aria-hidden="true" />
              Zoom in to read
            </span>
          </button>
        )}
      </div>
    </div>
  );
};

export default MermaidChart;
