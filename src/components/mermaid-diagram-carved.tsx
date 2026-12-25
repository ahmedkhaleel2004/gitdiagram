"use client";

import {
  memo,
  useCallback,
  useMemo,
  type CSSProperties,
  type RefObject,
} from "react";

import { CarvedDiagram } from "~/components/e6/carved-diagram";
import type {
  CarvedGeometry,
  CarvedTile,
  Rect,
} from "~/components/e6/carved-geometry";
import { CANVAS_PAD, canvasSize, TITLE_SIZE } from "./mermaid-diagram-carving";

export {
  CANVAS_PAD,
  canvasSize,
  pickCarveScale,
  pickCompactCarving,
  VIEWER_TEXT,
} from "./mermaid-diagram-carving";

/*
 * The repository page's diagram, carved: Mermaid lays it out (in a hidden
 * render target, through the same sanitizer and link rules), extractLayout()
 * reads its geometry, and the carved renderer draws it here on a sized
 * canvas the viewer pans and zooms (use-mermaid-viewport.ts).
 */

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
  glow,
  hidden,
  reading = false,
  still = false,
  only,
  tileStyle,
}: {
  geometry: CarvedGeometry;
  rise: boolean;
  lamp?: RefObject<HTMLElement | null>;
  /** The surface whose glow follows the lamp: see CarvedDiagram. */
  glow?: RefObject<HTMLElement | null>;
  /** Parts out of view (a phone's crop in the page). */
  hidden?: ReadonlySet<string>;
  /** Drawn for reading (the repository page): see CarvedDiagram. */
  reading?: boolean;
  /** A picture only (the page's first drawing): see CarvedDiagram. */
  still?: boolean;
  /** Draw only what lies in this box (canvas pixels): see CarvedDiagram. */
  only?: Rect;
  /** More style for a key: see CarvedDiagram. */
  tileStyle?: (tile: CarvedTile) => CSSProperties | undefined;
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
        glow={glow}
        hidden={hidden}
        reading={reading}
        still={still}
        only={
          only && {
            ...only,
            x: only.x + geometry.bounds.x0 - CANVAS_PAD,
            y: only.y + geometry.bounds.y0 - CANVAS_PAD,
          }
        }
        tileStyle={tileStyle}
        style={place}
      />
    </div>
  );
});
