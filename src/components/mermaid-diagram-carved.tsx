"use client";

import { memo, useCallback, useMemo, type RefObject } from "react";

import { CarvedDiagram } from "~/components/e6/carved-diagram";
import type { CarvedGeometry, Measure } from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { carveForViewer } from "~/components/mermaid-diagram-layout";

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
      labels: geometry.labels.length,
      folds: geometry.tiles.filter((tile) => tile.wrap).length,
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
      zoom: Math.min(
        1,
        width / size.width,
        height === undefined ? 1 : height / size.height,
      ),
    };
  });
  const labels = Math.max(...carvings.map((carving) => carving.labels));
  const folds = Math.min(...carvings.map((carving) => carving.folds));
  const cuts = Math.min(...carvings.map((carving) => carving.cuts));
  let best: (typeof carvings)[number] | null = null;
  for (const carving of carvings) {
    if (
      carving.labels < labels ||
      carving.cuts > cuts ||
      carving.folds > folds + 2
    )
      continue;
    if (!best || carving.zoom > best.zoom + 0.001) best = carving;
  }
  return (best ?? carvings[0]!).scale;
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
