"use client";

import { useEffect, useMemo, useState } from "react";

import {
  CarvedDiagram,
  getSharedTextMeasure,
  readySharedTextMeasure,
} from "~/components/e6/carved-diagram";
import {
  carveLayout,
  type CarvedGeometry,
} from "~/components/e6/carved-geometry";
import {
  HOVER_PREVIEW_WIDTH_PX,
  hoverPreviewBodyHeight,
  type PreviewDiagram,
} from "~/components/browse-catalog-shared";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import {
  computeCarvedLayout,
  loadLayoutFont,
  loadMermaid,
} from "~/features/diagram/compute-layout";
import { keepLayout, readLayout } from "~/features/diagram/layout-cache";
import { checkLayout } from "~/features/diagram/layout-check";
import styles from "./browse-catalog.module.css";

/*
 * The browse page's hover preview: a listing's diagram, carved as the
 * repository page carves it, from the same layout. Where the layout comes
 * from decides how soon it shows:
 *
 *   1. carved already this visit: at once;
 *   2. kept in this browser (layout-cache.ts, shared with the repository
 *      page) or stored on the server and sent with the diagram (checked
 *      field by field, layout-check.ts): carved in a few milliseconds, in
 *      the same frame the card opens;
 *   3. neither: laid out here with Mermaid and ELK (compute-layout.ts, the
 *      repository page's own way, ELK in a worker), out of sight, and kept
 *      in this browser for the next hover and the repository page.
 *
 * Every way it can't be drawn is logged.
 */

/**
 * How long a preview whose diagram is still being laid out stays out of
 * sight after it opens; past this the card shows, its light blinking, and
 * the diagram fades in when carved. Only diagrams with no stored layout
 * ever wait.
 */
const PREVIEW_WAIT_FRAME_MS = 140;
/** Longest a diagram is laid out here before its card says it can't be shown. */
const CARVE_TIMEOUT_MS = 15_000;

/** Room kept around the diagram inside its tray. */
const PREVIEW_PADDING = 16;
/** Below this the keys turn to specks: show part of the diagram instead. */
const MIN_PREVIEW_SCALE = 0.16;

/** Geometries already carved this visit, by diagram source (most recent last). */
const MAX_CACHED_GEOMETRIES = 60;
const geometryCache = new Map<string, CarvedGeometry>();
/** Layouts under way in this browser, so a row laid out ahead is not laid out twice. */
const carvings = new Map<string, Promise<CarvedGeometry>>();
/** Diagrams whose stored layout failed its check (logged once each). */
const refusedStored = new Set<string>();

function remember(chart: string, geometry: CarvedGeometry): CarvedGeometry {
  geometryCache.delete(chart);
  geometryCache.set(chart, geometry);
  while (geometryCache.size > MAX_CACHED_GEOMETRIES) {
    const oldest = geometryCache.keys().next().value;
    if (oldest === undefined) break;
    geometryCache.delete(oldest);
  }
  return geometry;
}

/** A layout that needs no Mermaid: kept in this browser, or the stored one. */
function layoutAtHand(diagram: PreviewDiagram): CarvedLayout | null {
  const { chart, layout: stored } = diagram;
  const kept = readLayout(chart);
  if (kept) return kept;
  if (stored === undefined || refusedStored.has(chart)) return null;
  const checked = checkLayout(stored, chart);
  if (checked.layout) return checked.layout;
  refusedStored.add(chart);
  console.info(
    `[gitdiagram] A preview's stored layout can't be drawn (${checked.problem}); laying the diagram out in this browser.`,
  );
  return null;
}

/**
 * The diagram's carving if it can be had without waiting (carved before,
 * or a layout at hand and the text measurer ready), else null. Starts no
 * work of its own.
 */
export function previewGeometryNow(
  diagram: PreviewDiagram,
): CarvedGeometry | null {
  const known = geometryCache.get(diagram.chart);
  if (known) return remember(diagram.chart, known);
  const measure = readySharedTextMeasure();
  if (!measure) return null;
  const layout = layoutAtHand(diagram);
  return layout
    ? remember(diagram.chart, carveLayout(layout, { scale: 1, measure }))
    : null;
}

/** The diagram's carving: at once if it can be, else laid out here. */
function carvePreview(diagram: PreviewDiagram): Promise<CarvedGeometry> {
  const now = previewGeometryNow(diagram);
  if (now) return Promise.resolve(now);
  const { chart } = diagram;
  const pending = carvings.get(chart);
  if (pending) return pending;
  const work = (async () => {
    const measure = await getSharedTextMeasure();
    const ready = previewGeometryNow(diagram);
    if (ready) return ready;
    const computed = await computeCarvedLayout(chart);
    if (!computed) throw new Error("The layout was cancelled.");
    // A layout measured in this device's fonts (the site's did not load)
    // is drawn, never kept.
    if (computed.inLayoutFont) keepLayout(chart, computed.layout);
    return remember(chart, carveLayout(computed.layout, { scale: 1, measure }));
  })();
  // A layout that never finishes must not leave the card waiting for ever.
  let timer: number | undefined;
  const carving = Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = window.setTimeout(
        () =>
          reject(
            new Error(`the layout took over ${CARVE_TIMEOUT_MS / 1000} s`),
          ),
        CARVE_TIMEOUT_MS,
      );
    }),
  ]).finally(() => {
    window.clearTimeout(timer);
    carvings.delete(chart);
  });
  carvings.set(chart, carving);
  return carving;
}

/** Loads what a carving needs, ahead of the first hover. */
export function preloadCarvedPreview() {
  if (typeof document !== "undefined") void getSharedTextMeasure();
}

/** A diagram small enough to lay out in a moment, to warm the layout code with. */
const WARM_UP_CHART = 'flowchart TD\n  a["a"] --> b["b"]';
let warmedUp = false;

/**
 * Gets the carver ready before the first hover, once the page is idle: the
 * text measurer, and for diagrams with no stored layout Mermaid's first
 * drawing (it also loads the flowchart code and starts ELK's worker), which
 * made the first such preview of a visit take about a second longer.
 */
export function warmPreviewCarver() {
  if (warmedUp || typeof document === "undefined") return;
  warmedUp = true;
  void getSharedTextMeasure();
  void Promise.all([loadMermaid(), loadLayoutFont()])
    .then(() => computeCarvedLayout(WARM_UP_CHART))
    .catch((error: unknown) => {
      // The real preview reports its own failure; this only primes it.
      console.warn("[gitdiagram] Browse preview warm-up failed:", error);
    });
}

/**
 * Carves a diagram before its preview is asked for (the row under the
 * pointer while the hover intent runs, the rows beside an open preview).
 * Resolves once it can be drawn at once; never rejects (the preview that
 * shows it reports a failure itself).
 */
export function carvePreviewAhead(diagram: PreviewDiagram): Promise<boolean> {
  return carvePreview(diagram).then(
    () => true,
    () => false,
  );
}

/** Whether the diagram's preview would draw in the frame it opens. */
export function previewDrawsAtOnce(diagram: PreviewDiagram): boolean {
  return previewGeometryNow(diagram) !== null;
}

function PreviewPlane({
  body,
  geometry,
}: {
  /** The diagram area: the card's width less the tray's 8px sides. */
  body: { width: number; height: number };
  geometry: CarvedGeometry;
}) {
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

type Carving =
  { chart: string; geometry: CarvedGeometry } | { chart: string; error: true };

interface BrowseDiagramPreviewProps {
  diagram: PreviewDiagram | null;
  repoLabel: string;
  status: "loading" | "ready" | "error";
  /** The card's width (its diagram keeps one shape at every width). */
  width?: number;
}

/**
 * The card beside a hovered listing. It opens with its diagram drawn when
 * the layout is at hand; one laid out here keeps the card out of sight a
 * moment (the row's own highlight answers the pointer at once), then shows
 * it with a blinking light until the diagram fades in. When the diagram
 * can't be had it still opens, and says so.
 */
export function BrowseDiagramPreview({
  diagram,
  repoLabel,
  status,
  width = HOVER_PREVIEW_WIDTH_PX,
}: BrowseDiagramPreviewProps) {
  const [carved, setCarved] = useState<Carving | null>(null);
  const [waiting, setWaiting] = useState(false);
  const slash = repoLabel.indexOf("/");
  const chart = status === "ready" ? (diagram?.chart ?? null) : null;
  // Drawn in this very render when it can be (no effect, no second frame).
  const geometryNow = useMemo(
    () => (diagram && status === "ready" ? previewGeometryNow(diagram) : null),
    [diagram, status],
  );
  const own = carved?.chart === chart ? carved : null;
  const geometry =
    geometryNow ?? (own && "geometry" in own ? own.geometry : null);
  const unavailable =
    status === "error" ||
    (status === "ready" && (!chart || (own !== null && "error" in own)));
  const shown = !unavailable && geometry !== null;
  const body = { width: width - 16, height: hoverPreviewBodyHeight(width) };

  useEffect(() => {
    if (geometryNow || !diagram || status !== "ready") return;
    let cancelled = false;
    carvePreview(diagram).then(
      (result) => {
        if (!cancelled) setCarved({ chart: diagram.chart, geometry: result });
      },
      (error: unknown) => {
        if (cancelled) return;
        console.error(
          `[gitdiagram] The preview of ${repoLabel} can't be drawn:`,
          error,
        );
        setCarved({ chart: diagram.chart, error: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [diagram, geometryNow, repoLabel, status]);

  // One card per row (its key): the wait is counted from when it opened,
  // and ends unseen if the diagram is drawn first.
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
      data-unavailable={unavailable || undefined}
      className={styles.preview}
    >
      <div className={styles.previewHead}>
        <span className="e6-led" data-on={!unavailable} />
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
        {geometry && !unavailable ? (
          <PreviewPlane body={body} geometry={geometry} />
        ) : unavailable ? (
          <p className={styles.previewNote}>
            No preview of this diagram right now.
            <span>Open it to see the whole diagram.</span>
          </p>
        ) : (
          // Only a slow one ever shows this (it fades in late).
          <p className={styles.previewNote} data-loading>
            Loading preview
          </p>
        )}
      </div>
    </div>
  );
}
