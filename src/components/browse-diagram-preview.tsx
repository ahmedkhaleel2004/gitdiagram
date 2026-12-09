"use client";

import { useCallback, useEffect, useState } from "react";

import {
  CarvedDiagram,
  useCarvedGeometry,
} from "~/components/e6/carved-diagram";
import {
  HOVER_PREVIEW_WIDTH_PX,
  hoverPreviewBodyHeight,
} from "~/components/browse-catalog-shared";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import styles from "./browse-catalog.module.css";

/**
 * How long a preview whose diagram is still on its way stays out of sight
 * after its hover intent; past this the card shows, its light blinking, and
 * the diagram fades in when carved. Most arrive before it.
 */
const PREVIEW_WAIT_FRAME_MS = 140;

/** Room kept around the diagram inside its tray. */
const PREVIEW_PADDING = 16;
/** Below this the keys turn to specks: show part of the diagram instead. */
const MIN_PREVIEW_SCALE = 0.16;

/** Layouts already carved this visit, by diagram source (most recent last). */
const MAX_CACHED_LAYOUTS = 40;
const layoutCache = new Map<string, CarvedLayout>();
/** Carvings under way, so a row carved ahead is not carved twice. */
const carvings = new Map<string, Promise<CarvedLayout>>();

/** Loads what a carving needs, ahead of the first hover. */
export function preloadCarvedPreview() {
  void import("mermaid");
  void import("dompurify");
}

/** A diagram small enough to carve in a moment, to warm the carver with. */
const WARM_UP_CHART = 'flowchart TD\n  a["a"] --> b["b"]';
let warmedUp = false;

/**
 * Gets the carver ready before the first hover: Mermaid's first drawing
 * also loads the flowchart and its layout engine, which made the first
 * preview of a visit take about a second longer than the rest.
 */
export function warmPreviewCarver() {
  if (warmedUp) return;
  warmedUp = true;
  carveSource(WARM_UP_CHART).catch((error: unknown) => {
    // The real preview reports its own failure; this only primes the carver.
    console.warn("Browse preview warm-up failed:", error);
  });
}

/**
 * Carves a diagram before its preview is asked for (the row under the
 * pointer while the hover intent runs, the rows beside an open preview).
 */
export function carvePreviewAhead(chart: string) {
  carveSource(chart).catch(() => {
    // The preview that shows it carves again and reports a failure itself.
  });
}

/**
 * Renders the diagram with Mermaid off screen, as the repository page does,
 * then reads its layout for the carved renderer: the same parts, groups and
 * connections, in the site's own material.
 */
function carveSource(chart: string): Promise<CarvedLayout> {
  const known = layoutCache.get(chart);
  if (known) return Promise.resolve(known);
  const pending = carvings.get(chart);
  if (pending) return pending;
  const carving = carveNow(chart).finally(() => carvings.delete(chart));
  carvings.set(chart, carving);
  return carving;
}

async function carveNow(chart: string): Promise<CarvedLayout> {
  const [
    { default: mermaid },
    { default: DOMPurify },
    { buildMermaidConfig, MERMAID_SVG_SANITIZE_OPTIONS },
    { enforceSafeMermaidLinks, sanitizeMermaidSourceForRender },
    { createHiddenRenderTarget, withDomNodesSerializingSafely },
    { extractLayout },
  ] = await Promise.all([
    import("mermaid"),
    import("dompurify"),
    import("~/features/diagram/mermaid-config"),
    import("~/features/diagram/mermaid-security"),
    import("~/components/mermaid-diagram-helpers"),
    import("~/features/diagram/extract-layout"),
  ]);
  mermaid.initialize(buildMermaidConfig({ isDark: false }));
  const target = createHiddenRenderTarget(1200);
  try {
    const { svg } = await withDomNodesSerializingSafely(() =>
      mermaid.render(
        `browse-preview-${Math.random().toString(36).slice(2)}`,
        sanitizeMermaidSourceForRender(chart),
        target,
      ),
    );
    target.innerHTML = DOMPurify.sanitize(svg, MERMAID_SVG_SANITIZE_OPTIONS);
    enforceSafeMermaidLinks(target);
    const element = target.querySelector("svg");
    if (!element) throw new Error("The preview render has no diagram.");
    const layout = extractLayout(element, { source: chart });
    if (!layout.nodes.length) throw new Error("The preview has no parts.");
    layoutCache.set(chart, layout);
    while (layoutCache.size > MAX_CACHED_LAYOUTS) {
      const oldest = layoutCache.keys().next().value;
      if (oldest === undefined) break;
      layoutCache.delete(oldest);
    }
    return layout;
  } finally {
    target.remove();
  }
}

type Carving =
  { chart: string; layout: CarvedLayout } | { chart: string; error: true };

function CarvedPreview({
  body,
  chart,
  onFailed,
  onReady,
}: {
  /** The diagram area: the card's width less the tray's 8px sides. */
  body: { width: number; height: number };
  chart: string;
  onFailed: () => void;
  onReady: () => void;
}) {
  const [carving, setCarving] = useState<Carving | null>(() => {
    const layout = layoutCache.get(chart);
    return layout ? { chart, layout } : null;
  });
  const current = carving?.chart === chart ? carving : null;

  useEffect(() => {
    let cancelled = false;
    carveSource(chart)
      .then((layout) => {
        if (!cancelled) setCarving({ chart, layout });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("Browse preview could not be carved:", error);
        setCarving({ chart, error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [chart]);

  const failed = current !== null && "error" in current;
  useEffect(() => {
    if (failed) onFailed();
  }, [failed, onFailed]);

  const geometry = useCarvedGeometry(
    current && "layout" in current ? current.layout : null,
    1,
  );
  const ready = geometry !== null;
  useEffect(() => {
    if (ready) onReady();
  }, [ready, onReady]);

  if (!geometry) return null;
  // The drawn parts' own box (the plane around them has a margin).
  const { x0, y0, x1, y1 } = geometry.bounds;
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const room = {
    width: body.width - PREVIEW_PADDING * 2,
    height: body.height - PREVIEW_PADDING * 2,
  };
  // The whole diagram, centred, when it can be shown legibly; a very large
  // one is shown from its top (where it starts), cut off at the edges.
  const fit = Math.min(1, room.width / width, room.height / height);
  const scale = Math.max(fit, MIN_PREVIEW_SCALE);
  const tall = height * scale > room.height;
  const cropped = scale > fit;
  const left = (body.width - width * scale) / 2 - x0 * scale;
  const top = tall
    ? PREVIEW_PADDING - y0 * scale
    : (body.height - height * scale) / 2 - y0 * scale;
  return (
    <div className={styles.previewCarved} data-cropped={cropped || undefined}>
      <CarvedDiagram
        geometry={geometry}
        rise={false}
        style={{
          top: 0,
          left: 0,
          transform: `translate(${left}px, ${top}px) scale(${scale})`,
          transformOrigin: "0 0",
        }}
        className={styles.previewPlane}
      />
    </div>
  );
}

interface BrowseDiagramPreviewProps {
  chart: string | null;
  repoLabel: string;
  status: "loading" | "ready" | "error";
  /** The card's width (its diagram keeps one shape at every width). */
  width?: number;
}

/**
 * The card beside a hovered listing. It stays out of sight while its
 * diagram is carved (the row's own highlight answers the pointer at once);
 * a diagram that takes longer than a moment gets the card first, with a
 * blinking light. It never shows when the diagram cannot be had.
 */
export function BrowseDiagramPreview({
  chart,
  repoLabel,
  status,
  width = HOVER_PREVIEW_WIDTH_PX,
}: BrowseDiagramPreviewProps) {
  const [failedChart, setFailedChart] = useState<string | null>(null);
  const [readyChart, setReadyChart] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const slash = repoLabel.indexOf("/");
  const unavailable =
    status === "error" ||
    (status === "ready" && (!chart || failedChart === chart));
  const shown = !unavailable && chart !== null && readyChart === chart;
  const body = { width: width - 16, height: hoverPreviewBodyHeight(width) };
  const handleReady = useCallback(() => setReadyChart(chart), [chart]);
  const handleFailed = useCallback(() => setFailedChart(chart), [chart]);
  // One card per row (its key): the wait is counted from when it opened,
  // and ends unseen if the diagram is carved first.
  useEffect(() => {
    if (shown) return;
    const timeout = window.setTimeout(
      () => setWaiting(true),
      PREVIEW_WAIT_FRAME_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [shown]);

  return (
    <div
      aria-hidden="true"
      data-testid="mermaid-preview"
      data-ready={shown || undefined}
      data-waiting={(!shown && !unavailable && waiting) || undefined}
      data-waited={(shown && waiting) || undefined}
      className={styles.preview}
    >
      <div className={styles.previewHead}>
        <span className="e6-led" data-on="true" />
        <span className={styles.previewName}>
          <span className={styles.owner}>{repoLabel.slice(0, slash + 1)}</span>
          <span className={styles.repo}>{repoLabel.slice(slash + 1)}</span>
        </span>
        <span className={`e6-kicker ${styles.previewKicker}`}>Preview</span>
      </div>

      <div
        className={`e6-pocket ${styles.previewBody}`}
        style={{ height: body.height }}
      >
        {unavailable || status === "loading" || !chart ? null : (
          <CarvedPreview
            body={body}
            chart={chart}
            onFailed={handleFailed}
            onReady={handleReady}
          />
        )}
      </div>
    </div>
  );
}
