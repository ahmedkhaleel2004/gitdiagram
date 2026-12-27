"use client";

import {
  memo,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import { CANVAS_PAD, canvasSize } from "~/components/mermaid-diagram-carving";
import type { ViewWindow } from "~/hooks/use-mermaid-viewport";

import styles from "./mermaid-diagram.module.css";

// The map's largest size on screen.
const MAX_W = 160;
const MAX_H = 104;
// A window this close to the drawing's edges shows all of it: no map.
const WHOLE_SLACK = CANVAS_PAD + 2;

/**
 * The overview map in the viewer's corner: the whole diagram, small, with
 * the part in view outlined. A press moves the view there; dragging the
 * outline pans. It hides while the whole diagram is in view (Fit).
 *
 * It follows the view outside React (watchView), so panning and zooming
 * never re-render it.
 */
export const DiagramOverview = memo(function DiagramOverview({
  geometry,
  watchView,
  centerOn,
}: {
  geometry: CarvedGeometry;
  watchView: (listener: ((window: ViewWindow | null) => void) | null) => void;
  centerOn: (x: number, y: number, animate?: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<SVGRectElement>(null);
  const dragging = useRef<number | null>(null);
  const { width, height } = canvasSize(geometry);
  const fit = Math.min(MAX_W / width, MAX_H / height);
  const { x0, y0 } = geometry.bounds;

  useEffect(() => {
    watchView((current) => {
      const element = root.current;
      const outline = frame.current;
      if (!element || !outline) return;
      if (!current) {
        element.dataset.shown = "false";
        return;
      }
      const { view } = current;
      const left = -view.x / view.scale;
      const top = -view.y / view.scale;
      const right = left + current.width / view.scale;
      const bottom = top + current.height / view.scale;
      const whole =
        left <= WHOLE_SLACK &&
        top <= WHOLE_SLACK &&
        right >= width - WHOLE_SLACK &&
        bottom >= height - WHOLE_SLACK;
      element.dataset.shown = String(!whole);
      // The outline stays on the map, however far past the drawing the
      // view reaches.
      const x = Math.max(0, left);
      const y = Math.max(0, top);
      outline.setAttribute("x", x.toFixed(1));
      outline.setAttribute("y", y.toFixed(1));
      outline.setAttribute(
        "width",
        Math.max(0, Math.min(width, right) - x).toFixed(1),
      );
      outline.setAttribute(
        "height",
        Math.max(0, Math.min(height, bottom) - y).toFixed(1),
      );
    });
    return () => watchView(null);
  }, [height, watchView, width]);

  const moveTo = (
    event: ReactPointerEvent<SVGSVGElement>,
    animate: boolean,
  ) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) return;
    centerOn(
      ((event.clientX - box.left) / box.width) * width,
      ((event.clientY - box.top) / box.height) * height,
      animate,
    );
  };

  return (
    <div
      ref={root}
      className={styles.overview}
      data-shown="false"
      // The viewer's own drag and click leave it alone (as its keys).
      data-diagram-toolbar=""
      aria-hidden="true"
    >
      <svg
        width={Math.round(width * fit)}
        height={Math.round(height * fit)}
        viewBox={`0 0 ${width} ${height}`}
        onPointerDown={(event) => {
          if (event.button !== 0 || dragging.current !== null) return;
          event.preventDefault();
          event.stopPropagation();
          dragging.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          root.current?.setAttribute("data-dragging", "");
          moveTo(event, true);
        }}
        onPointerMove={(event) => {
          if (dragging.current !== event.pointerId) return;
          moveTo(event, false);
        }}
        onPointerUp={(event) => {
          if (dragging.current !== event.pointerId) return;
          dragging.current = null;
          root.current?.removeAttribute("data-dragging");
        }}
        onPointerCancel={() => {
          dragging.current = null;
          root.current?.removeAttribute("data-dragging");
        }}
      >
        <g transform={`translate(${CANVAS_PAD - x0} ${CANVAS_PAD - y0})`}>
          {geometry.pockets.map((pocket) => (
            <rect
              key={pocket.id}
              className={styles.overviewGroup}
              x={pocket.x}
              y={pocket.y}
              width={pocket.w}
              height={pocket.h}
              rx={14}
            />
          ))}
          {geometry.grooves.map((groove) => (
            <path
              key={groove.id}
              className={styles.overviewLine}
              d={groove.d}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {geometry.tiles.map((tile) => (
            <rect
              key={tile.id}
              className={styles.overviewKey}
              x={tile.x}
              y={tile.y}
              width={tile.w}
              height={tile.h}
              rx={tile.round ? tile.w / 2 : 10}
              style={{
                fill: `var(--e6-t-${tile.tone.slice(4).toLowerCase()}-top, var(--e6-tile-top))`,
              }}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>
        <rect
          ref={frame}
          className={styles.overviewWindow}
          x={0}
          y={0}
          width={width}
          height={height}
          rx={8 / fit}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
});
