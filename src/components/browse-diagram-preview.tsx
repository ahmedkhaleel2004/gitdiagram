"use client";

import { useCallback, useEffect, useState } from "react";

import {
  CarvedDiagram,
  getSharedTextMeasure,
} from "~/components/e6/carved-diagram";
import {
  carveLayout,
  type CarvedGeometry,
} from "~/components/e6/carved-geometry";
import {
  HOVER_PREVIEW_WIDTH_PX,
  hoverPreviewBodyHeight,
} from "~/components/browse-catalog-shared";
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

/** Geometries already carved this visit, by diagram source (most recent last). */
const MAX_CACHED_GEOMETRIES = 40;
const geometryCache = new Map<string, CarvedGeometry>();
/** Carvings under way, so a row carved ahead is not carved twice. */
const carvings = new Map<string, Promise<CarvedGeometry>>();

function importPreviewDeps() {
  return Promise.all([
    import("mermaid"),
    import("dompurify"),
    import("~/features/diagram/mermaid-config"),
    import("~/features/diagram/mermaid-security"),
    import("~/components/mermaid-diagram-helpers"),
    import("~/features/diagram/extract-layout"),
  ]).then(
    ([
      { default: mermaid },
      { default: DOMPurify },
      { buildMermaidConfig, MERMAID_SVG_SANITIZE_OPTIONS },
      { enforceSafeMermaidLinks, sanitizeMermaidSourceForRender },
      { createHiddenRenderTarget, withDomNodesSerializingSafely },
      { extractLayout },
    ]) => ({
      mermaid,
      DOMPurify,
      buildMermaidConfig,
      MERMAID_SVG_SANITIZE_OPTIONS,
      enforceSafeMermaidLinks,
      sanitizeMermaidSourceForRender,
      createHiddenRenderTarget,
      withDomNodesSerializingSafely,
      extractLayout,
    }),
  );
}

type PreviewDeps = Awaited<ReturnType<typeof importPreviewDeps>>;

let previewDepsPromise: Promise<PreviewDeps> | null = null;
let reusableRenderTarget: HTMLDivElement | null = null;
let renderTargetBusy = false;

function loadPreviewDeps(): Promise<PreviewDeps> {
  if (!previewDepsPromise) {
    previewDepsPromise = importPreviewDeps().catch((error: unknown) => {
      previewDepsPromise = null;
      throw error;
    });
  }
  return previewDepsPromise;
}

/** Synchronously returns cached carved geometry if already ready this visit. */
function getCachedPreviewGeometry(chart: string | null): CarvedGeometry | null {
  if (!chart) return null;
  const cached = geometryCache.get(chart);
  if (!cached) return null;
  geometryCache.delete(chart);
  geometryCache.set(chart, cached);
  return cached;
}

/** Loads what a carving needs, ahead of the first hover. */
export function preloadCarvedPreview() {
  void loadPreviewDeps();
  if (typeof document !== "undefined") {
    void getSharedTextMeasure();
  }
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
  if (typeof document !== "undefined") {
    void getSharedTextMeasure();
  }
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
 * then extracts and carves its geometry once for the preview renderer.
 */
function carveSource(chart: string): Promise<CarvedGeometry> {
  const known = getCachedPreviewGeometry(chart);
  if (known) return Promise.resolve(known);
  const pending = carvings.get(chart);
  if (pending) return pending;
  const carving = carveNow(chart).finally(() => carvings.delete(chart));
  carvings.set(chart, carving);
  return carving;
}

async function carveNow(chart: string): Promise<CarvedGeometry> {
  const [deps, measure] = await Promise.all([
    loadPreviewDeps(),
    getSharedTextMeasure(),
  ]);
  const {
    mermaid,
    DOMPurify,
    buildMermaidConfig,
    MERMAID_SVG_SANITIZE_OPTIONS,
    enforceSafeMermaidLinks,
    sanitizeMermaidSourceForRender,
    createHiddenRenderTarget,
    withDomNodesSerializingSafely,
    extractLayout,
  } = deps;
  // Always restore the preview's Mermaid config: the repository viewer shares
  // the same Mermaid singleton and may switch dark theme or merged edges.
  mermaid.initialize(buildMermaidConfig({ isDark: false }));

  let target: HTMLDivElement;
  let ownsTarget = false;
  if (!renderTargetBusy) {
    renderTargetBusy = true;
    if (!reusableRenderTarget?.isConnected) {
      reusableRenderTarget = createHiddenRenderTarget(1200);
      reusableRenderTarget.style.contain = "layout style";
    }
    target = reusableRenderTarget;
  } else {
    ownsTarget = true;
    target = createHiddenRenderTarget(1200);
    target.style.contain = "layout style";
  }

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
    const geometry = carveLayout(layout, { scale: 1, measure });
    geometryCache.delete(chart);
    geometryCache.set(chart, geometry);
    while (geometryCache.size > MAX_CACHED_GEOMETRIES) {
      const oldest = geometryCache.keys().next().value;
      if (oldest === undefined) break;
      geometryCache.delete(oldest);
    }
    return geometry;
  } finally {
    if (ownsTarget) {
      target.remove();
    } else {
      target.innerHTML = "";
      renderTargetBusy = false;
    }
  }
}

type Carving =
  { chart: string; geometry: CarvedGeometry } | { chart: string; error: true };

function CarvedPreview({
  body,
  chart,
  initialGeometry,
  onFailed,
  onReady,
}: {
  /** The diagram area: the card's width less the tray's 8px sides. */
  body: { width: number; height: number };
  chart: string;
  initialGeometry: CarvedGeometry | null;
  onFailed: () => void;
  onReady: () => void;
}) {
  const [carving, setCarving] = useState<Carving | null>(() =>
    initialGeometry ? { chart, geometry: initialGeometry } : null,
  );
  const resolved = carving?.chart === chart ? carving : null;
  const current =
    resolved ?? (initialGeometry ? { chart, geometry: initialGeometry } : null);
  const alreadyResolved = current !== null;

  useEffect(() => {
    if (alreadyResolved) return;
    let cancelled = false;
    carveSource(chart)
      .then((geometry) => {
        if (!cancelled) setCarving({ chart, geometry });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("Browse preview could not be carved:", error);
        setCarving({ chart, error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [alreadyResolved, chart]);

  const failed = current !== null && "error" in current;
  useEffect(() => {
    if (failed) onFailed();
  }, [failed, onFailed]);

  const geometry = current && "geometry" in current ? current.geometry : null;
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
  const cachedGeometry =
    status === "ready" && chart ? getCachedPreviewGeometry(chart) : null;
  const unavailable =
    status === "error" ||
    (status === "ready" && (!chart || failedChart === chart));
  const shown =
    !unavailable &&
    chart !== null &&
    (cachedGeometry !== null || readyChart === chart);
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
            initialGeometry={cachedGeometry}
            onFailed={handleFailed}
            onReady={handleReady}
          />
        )}
      </div>
    </div>
  );
}
