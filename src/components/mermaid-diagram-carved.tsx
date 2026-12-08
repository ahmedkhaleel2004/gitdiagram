"use client";

import { memo, useCallback, useMemo, type RefObject } from "react";

import { CarvedDiagram } from "~/components/e6/carved-diagram";
import {
  carveLayout,
  type CarvedGeometry,
  type Measure,
} from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

/*
 * The repository page's diagram, carved: Mermaid lays it out (in a hidden
 * render target, through the same sanitizer and link rules), extractLayout()
 * reads its geometry, and the carved renderer draws it here on a sized
 * canvas the viewer pans and zooms (use-mermaid-viewport.ts).
 */

/** Room around the drawing, so rims and shadows are never cut. */
export const CANVAS_PAD = 18;
/** A key's name, in CSS pixels (carved-diagram.module.css). */
export const TITLE_SIZE = 12.5;
/**
 * Spacing scales to carve at, widest first. Text keeps its size, so a
 * smaller scale packs the same keys closer; below the last one keys crowd.
 */
const CARVE_SCALES = [0.9, 0.8, 0.72, 0.66, 0.6];

export function canvasSize(geometry: CarvedGeometry) {
  const { bounds } = geometry;
  return {
    width: Math.ceil(bounds.x1 - bounds.x0 + CANVAS_PAD * 2),
    height: Math.ceil(bounds.y1 - bounds.y0 + CANVAS_PAD * 2),
  };
}

/**
 * The widest spacing whose drawing fits `width` (the smallest when none
 * does; the page then shows it smaller, or the viewer zooms). Given
 * `height` (the viewer's room), the widest that fits both, so the whole
 * diagram opens at its own size; failing that, width alone decides.
 */
export function pickCarveScale(
  layout: CarvedLayout,
  measure: Measure,
  width: number,
  height?: number,
): number {
  let widthFit: number | null = null;
  for (const scale of CARVE_SCALES) {
    const size = canvasSize(carveLayout(layout, { scale, measure }));
    if (size.width > width) continue;
    widthFit ??= scale;
    if (height === undefined || size.height <= height) return scale;
  }
  return widthFit ?? CARVE_SCALES[CARVE_SCALES.length - 1]!;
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
}: {
  geometry: CarvedGeometry;
  rise: boolean;
  lamp?: RefObject<HTMLElement | null>;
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
      data-height={height}
      data-font-size={TITLE_SIZE}
      data-top-x={topX ?? undefined}
      style={{ position: "relative", width, height }}
    >
      <CarvedDiagram
        geometry={geometry}
        rise={rise}
        lamp={lamp ?? false}
        style={place}
      />
    </div>
  );
});
