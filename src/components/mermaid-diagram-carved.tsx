"use client";

import { memo, useCallback, useMemo, type RefObject } from "react";

import { CarvedDiagram } from "~/components/e6/carved-diagram";
import type { CarvedGeometry, Measure } from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import {
  carveForViewer,
  carvingFlaws,
  stretchRows,
} from "~/components/mermaid-diagram-layout";

/*
 * The repository page's diagram, carved: Mermaid lays it out (in a hidden
 * render target, through the same sanitizer and link rules), extractLayout()
 * reads its geometry, and the carved renderer draws it here on a sized
 * canvas the viewer pans and zooms (use-mermaid-viewport.ts).
 */

/** Room around the drawing, so rims and shadows are never cut. */
export const CANVAS_PAD = 18;
/** A key's name, in CSS pixels at the standard text size
 *  (carved-diagram.module.css). */
const TITLE_SIZE = 12.5;
/**
 * The page draws its diagram's names this much bigger than the standard
 * (home, browse): 14px names, 10.6px files and labels. Pass it to
 * useTextMeasure for a carving here.
 */
export const VIEWER_TEXT = 1.12;
/**
 * Spacing scales to carve at, widest first. Text keeps its size, so a
 * smaller scale packs the same keys closer; below the last one keys crowd.
 */
const CARVE_SCALES = [0.9, 0.8, 0.72, 0.66, 0.6];
// A key's file line: its padding, and the ↗ beside a linked one (not on a
// folded key). Keep in step with carved-diagram.module.css.
const FILE_PAD = 38;
const FOLDED_FILE_PAD = 26;

export function canvasSize(geometry: CarvedGeometry) {
  const { bounds } = geometry;
  return {
    width: Math.ceil(bounds.x1 - bounds.x0 + CANVAS_PAD * 2),
    height: Math.ceil(bounds.y1 - bounds.y0 + CANVAS_PAD * 2),
  };
}

/**
 * The spacing to carve at. Text keeps its size at every spacing, so a
 * tighter one draws the same diagram smaller, until names fold onto two
 * lines and connection labels lose their room (they are left out).
 *
 * Only carvings that keep every label they can, cut no more file names
 * short than they must and fold at most a couple more names, count; of those, the one that shows biggest in `width` (and
 * `height`, the viewer's room, when given), and of equals (all at their own
 * size) the widest spacing.
 */
/** What a carving costs a reader: labels kept, names folded, files cut,
 *  and anything that runs into something else (carvingFlaws). */
function carvingCost(geometry: CarvedGeometry, measure: Measure) {
  return {
    flaws: carvingFlaws(geometry),
    labels: geometry.labels.length,
    folds: geometry.tiles.filter((tile) => tile.wrap).length,
    wraps: geometry.tiles.filter((tile) => tile.fileWrap).length,
    cuts: geometry.tiles.filter(
      (tile) =>
        tile.file &&
        !tile.round &&
        !tile.fileWrap &&
        measure(tile.file, "file") +
          (tile.href && !tile.wrap ? FILE_PAD : FOLDED_FILE_PAD) *
            (measure.size ?? 1) >
          tile.w + 0.5,
    ).length,
  };
}

export function pickCarveScale(
  layout: CarvedLayout,
  measure: Measure,
  width: number,
  height?: number,
): number {
  const carvings = CARVE_SCALES.map((scale) => {
    const geometry = carveForViewer(layout, scale, measure);
    const size = canvasSize(geometry);
    return {
      scale,
      ...carvingCost(geometry, measure),
      zoom: Math.min(
        1,
        width / size.width,
        height === undefined ? 1 : height / size.height,
      ),
    };
  });
  // Nothing may run into anything: of the carvings with the fewest flaws
  // (none, as a rule), the rest of the rules choose.
  const flaws = Math.min(...carvings.map((carving) => carving.flaws));
  const clean = carvings.filter((carving) => carving.flaws === flaws);
  const labels = Math.max(...clean.map((carving) => carving.labels));
  const folds = Math.min(...clean.map((carving) => carving.folds));
  const cuts = Math.min(...clean.map((carving) => carving.cuts));
  let best: (typeof carvings)[number] | null = null;
  for (const carving of clean) {
    if (
      carving.labels < labels ||
      carving.cuts > cuts ||
      carving.folds > folds + 2
    )
      continue;
    if (!best || carving.zoom > best.zoom + 0.001) best = carving;
  }
  return (best ?? clean[0]!).scale;
}

// A compact carving (see pickCompactCarving): tighter spacings, and rows
// pulled further apart, so a wide diagram comes out narrower and taller.
const COMPACT_SCALES = [0.8, 0.72, 0.66, 0.6, 0.54, 0.48, 0.42];
const ROW_STRETCHES = [1, 1.25, 1.5, 1.8, 2.2];
// The zoom at which the page's names read (14px names at about 11.5px).
const COMPACT_TARGET = 0.82;
// Up to this much smaller, a carving with fewer names broken onto two
// lines wins.
const COMPACT_SLACK = 0.05;
// A diagram with ten labels or more may leave one out to read bigger.
const LABEL_SLACK = (labels: number) => (labels >= 10 ? 1 : 0);
// …and cut a couple more file names short (whole on hover) than it must.
const CUT_SLACK = 2;

/**
 * A wide diagram carved to read bigger across `width`: its spacing
 * tightened across and its rows pulled apart, so it grows taller instead
 * of wider, never past `maxHeight` on screen. Every label it can keep (one
 * fewer, of ten or more: LABEL_SLACK) and at most CUT_SLACK more file
 * names cut short than it must; names may fold onto two lines (a folded
 * name that reads beats one line that does not). Of those, within
 * COMPACT_SLACK of the biggest (up to a readable zoom), the fewest names
 * and file names broken onto two lines or cut short.
 */
export function pickCompactCarving(
  layout: CarvedLayout,
  measure: Measure,
  width: number,
  maxHeight: number,
): { scale: number; stretch: number; geometry: CarvedGeometry } {
  const carvings = ROW_STRETCHES.flatMap((stretch) => {
    const stretched = stretchRows(layout, stretch);
    return COMPACT_SCALES.map((scale) => {
      const geometry = carveForViewer(stretched, scale, measure);
      const size = canvasSize(geometry);
      const zoom = Math.min(1, width / size.width);
      return {
        scale,
        stretch,
        geometry,
        ...carvingCost(geometry, measure),
        zoom,
        tall: size.height * zoom > maxHeight,
      };
    });
  });
  // Nothing may run into anything: of the carvings with the fewest flaws
  // (none, as a rule), the rest of the rules choose.
  const flaws = Math.min(...carvings.map((carving) => carving.flaws));
  const labels = Math.max(
    ...carvings.filter((c) => c.flaws === flaws).map((c) => c.labels),
  );
  const cuts = Math.min(
    ...carvings.filter((c) => c.flaws === flaws).map((c) => c.cuts),
  );
  // Bigger counts up to a readable zoom (COMPACT_TARGET).
  const reach = (carving: (typeof carvings)[number]) =>
    Math.min(carving.zoom, COMPACT_TARGET);
  const fit = carvings.filter(
    (carving) =>
      carving.flaws <= flaws &&
      !carving.tall &&
      carving.labels >= labels - LABEL_SLACK(labels) &&
      carving.cuts <= cuts + CUT_SLACK,
  );
  // Within COMPACT_SLACK of the biggest, the fewest names broken onto more
  // lines (folded titles, wrapped file names), then the biggest.
  const most = Math.max(...fit.map(reach));
  const broken = (carving: (typeof carvings)[number]) =>
    carving.folds + carving.wraps + carving.cuts * 2;
  let best: (typeof carvings)[number] | null = null;
  for (const carving of fit) {
    if (reach(carving) < most - COMPACT_SLACK) continue;
    if (
      !best ||
      broken(carving) < broken(best) ||
      (broken(carving) === broken(best) && reach(carving) > reach(best) + 0.01)
    )
      best = carving;
  }
  const chosen = best ?? carvings[0]!;
  return {
    scale: chosen.scale,
    stretch: chosen.stretch,
    geometry: chosen.geometry,
  };
}

/** Where the flow starts: the topmost key's centre, in canvas pixels. */
function topKeyX(geometry: CarvedGeometry): number | null {
  let top: CarvedGeometry["tiles"][number] | null = null;
  for (const tile of geometry.tiles) if (!top || tile.y < top.y) top = tile;
  return top ? top.x + top.w / 2 - geometry.bounds.x0 + CANVAS_PAD : null;
}

// The geometry each mounted canvas draws, for the PNG export.
const drawnGeometry = new WeakMap<Element, CarvedGeometry>();

/** The geometry a carved canvas in the page is drawing, if it is one. */
export function carvedGeometryOf(
  element: Element | null,
): CarvedGeometry | null {
  return (element && drawnGeometry.get(element)) ?? null;
}

export const CarvedCanvas = memo(function CarvedCanvas({
  geometry,
  rise,
  lamp,
  hidden,
  reading = false,
}: {
  geometry: CarvedGeometry;
  rise: boolean;
  lamp?: RefObject<HTMLElement | null>;
  /** Parts out of view (a phone's crop in the page). */
  hidden?: ReadonlySet<string>;
  /** Drawn for reading (the repository page): see CarvedDiagram. */
  reading?: boolean;
}) {
  const { width, height } = canvasSize(geometry);
  const topX = topKeyX(geometry);
  const place = useMemo(
    () => ({
      position: "absolute" as const,
      left: CANVAS_PAD - geometry.bounds.x0,
      top: CANVAS_PAD - geometry.bounds.y0,
    }),
    [geometry],
  );
  const register = useCallback(
    (element: HTMLDivElement | null) => {
      if (element) drawnGeometry.set(element, geometry);
    },
    [geometry],
  );
  return (
    <div
      ref={register}
      data-diagram-canvas=""
      data-width={width}
      data-carve-scale={geometry.scale}
      data-height={height}
      data-font-size={TITLE_SIZE * (geometry.text ?? 1)}
      data-top-x={topX ?? undefined}
      style={{ position: "relative", width, height }}
    >
      <CarvedDiagram
        geometry={geometry}
        rise={rise}
        lamp={lamp ?? false}
        hidden={hidden}
        reading={reading}
        style={place}
      />
    </div>
  );
});
