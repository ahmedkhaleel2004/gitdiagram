"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

import type { CarvedGeometry, Measure } from "~/components/e6/carved-geometry";
import {
  CANVAS_PAD,
  canvasSize,
  pickCarveScale,
} from "~/components/mermaid-diagram-carved";
import {
  carveForViewer,
  openingWindow,
} from "~/components/mermaid-diagram-layout";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

/**
 * How a stored diagram sits in a still frame `width` pixels wide: whole
 * and centred when it reads at `readable` or larger, otherwise a window
 * on it at `cropZoom`, opened the way the repository page opens one (on
 * the flow's start, with as many whole keys as fit, its sides in the gaps
 * between keys), no taller than `cropHeight`.
 */
export interface DiagramFrame {
  geometry: CarvedGeometry;
  /** The whole drawing, in its own pixels. */
  size: { width: number; height: number };
  zoom: number;
  /** The window's top-left corner, in the drawing's pixels. */
  x: number;
  y: number;
  /** The frame's drawing area, in screen pixels. */
  height: number;
  /** Sides of the drawing the window leaves out (faded at the edge). */
  cut: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  cropped: boolean;
  /** Keys wholly inside the window. */
  shown: number;
}

export function frameDiagram(
  layout: CarvedLayout,
  measure: Measure,
  width: number,
  {
    readable,
    cropZoom,
    maxHeight,
    cropHeight = maxHeight,
    anchor = "entry",
  }: {
    readable: number;
    cropZoom: number;
    /** The tallest the whole diagram may be shown. */
    maxHeight: number;
    /** The tallest a window on it may be (a crop needs less room). */
    cropHeight?: number;
    /** "entry": open where the flow starts, like the repository page.
     *  "densest": the window holding the most whole keys (a picture). */
    anchor?: "entry" | "densest";
  },
): DiagramFrame {
  const scale = pickCarveScale(layout, measure, width, maxHeight);
  const geometry = carveForViewer(layout, scale, measure);
  const size = canvasSize(geometry);
  const fit = Math.min(1, width / size.width, maxHeight / size.height);
  const none = { top: false, right: false, bottom: false, left: false };
  if (fit >= readable) {
    return {
      geometry,
      size,
      zoom: fit,
      x: (size.width - width / fit) / 2,
      y: 0,
      height: Math.ceil(size.height * fit),
      cut: none,
      cropped: false,
      shown: geometry.tiles.length,
    };
  }
  // A little smaller when that keeps the window's sides off the keys.
  const zooms = [cropZoom, cropZoom * 0.92, cropZoom * 0.85].filter(
    (zoom, index) => index === 0 || zoom >= readable * 0.95,
  );
  const tries = zooms.map((zoom) => {
    const viewW = width / zoom;
    const viewH = Math.min(size.height, cropHeight / zoom);
    const at =
      anchor === "densest"
        ? { ...densestWindow(geometry, viewW, viewH), cuts: 0 }
        : clearSides(
            geometry,
            openingWindow(geometry, CANVAS_PAD, viewW, viewH),
            viewW,
            viewH,
          );
    return { zoom, viewW, viewH, at };
  });
  const { zoom, viewW, viewH, at } =
    tries.find((attempt) => attempt.at.cuts === 0) ?? tries[0]!;
  const x = viewW >= size.width ? (size.width - viewW) / 2 : at.x;
  const y = at.y;
  const { x0, y0 } = geometry.bounds;
  const shown = geometry.tiles.filter((tile) => {
    const left = tile.x - x0 + CANVAS_PAD;
    const top = tile.y - y0 + CANVAS_PAD;
    return (
      left >= x - 0.5 &&
      top >= y - 0.5 &&
      left + tile.w <= x + viewW + 0.5 &&
      top + tile.h <= y + viewH + 0.5
    );
  }).length;
  return {
    geometry,
    size,
    zoom,
    x,
    y,
    height: Math.ceil(viewH * zoom),
    cut: {
      top: y > 0.5,
      bottom: y + viewH < size.height - 0.5,
      left: x > 0.5,
      right: x + viewW < size.width - 0.5,
    },
    cropped: true,
    shown,
  };
}

// Room kept around the keys a window holds.
const MARGIN = 14;

/** The `width` × `height` window (canvas pixels) that holds the most whole
 *  keys, centred on them. */
function densestWindow(
  geometry: CarvedGeometry,
  width: number,
  height: number,
): { x: number; y: number } {
  const { x0, y0, x1, y1 } = geometry.bounds;
  const canvasW = x1 - x0 + CANVAS_PAD * 2;
  const canvasH = y1 - y0 + CANVAS_PAD * 2;
  const keys = keysOf(geometry);
  const clamp = (value: number, room: number, size: number) =>
    size >= room
      ? (room - size) / 2
      : Math.min(Math.max(value, 0), room - size);
  const xs = keys.flatMap((key) => [
    clamp(key.left - MARGIN, canvasW, width),
    clamp(key.right + MARGIN - width, canvasW, width),
  ]);
  const ys = keys.flatMap((key) => [
    clamp(key.top - MARGIN, canvasH, height),
    clamp(key.bottom + MARGIN - height, canvasH, height),
  ]);
  const held = (x: number, y: number) =>
    keys.filter(
      (key) =>
        key.left >= x &&
        key.top >= y &&
        key.right <= x + width &&
        key.bottom <= y + height,
    );
  let best = { x: xs[0] ?? 0, y: ys[0] ?? 0, count: -1 };
  for (const y of ys)
    for (const x of xs) {
      const count = held(x, y).length;
      // Of equals, the one nearer the top: where a diagram starts.
      if (count > best.count || (count === best.count && y < best.y))
        best = { x, y, count };
    }
  const inside = held(best.x, best.y);
  if (!inside.length) return { x: best.x, y: best.y };
  const left = Math.min(...inside.map((key) => key.left));
  const right = Math.max(...inside.map((key) => key.right));
  const top = Math.min(...inside.map((key) => key.top));
  const bottom = Math.max(...inside.map((key) => key.bottom));
  return {
    x: clamp(left - (width - (right - left)) / 2, canvasW, width),
    y: clamp(top - (height - (bottom - top)) / 2, canvasH, height),
  };
}

/** The drawing's keys, in canvas pixels. */
function keysOf(geometry: CarvedGeometry) {
  const { x0, y0 } = geometry.bounds;
  return geometry.tiles.map((tile) => ({
    left: tile.x - x0 + CANVAS_PAD,
    top: tile.y - y0 + CANVAS_PAD,
    right: tile.x + tile.w - x0 + CANVAS_PAD,
    bottom: tile.y + tile.h - y0 + CANVAS_PAD,
    depth: tile.depth,
  }));
}

/**
 * Slides an opening window sideways (up to half its width, keeping the
 * flow's first key in it) so its sides fall in the gaps between keys: a
 * key cut in half at the edge of a still picture reads as a mistake. Says
 * how many keys its sides still cut.
 */
function clearSides(
  geometry: CarvedGeometry,
  at: { x: number; y: number },
  width: number,
  height: number,
): { x: number; y: number; cuts: number } {
  const keys = keysOf(geometry);
  const { x0, x1 } = geometry.bounds;
  const canvasW = x1 - x0 + CANVAS_PAD * 2;
  if (width >= canvasW) return { ...at, cuts: 0 };
  const entry = [...keys].sort(
    (a, b) => a.depth - b.depth || a.top - b.top || a.left - b.left,
  )[0];
  const level = keys.filter(
    (key) => key.bottom > at.y && key.top < at.y + height,
  );
  const score = (x: number) => {
    let cuts = 0;
    let whole = 0;
    for (const key of level) {
      const inside = key.left >= x && key.right <= x + width;
      const outside = key.right <= x || key.left >= x + width;
      if (inside)
        whole += key.top >= at.y && key.bottom <= at.y + height ? 1 : 0;
      else if (!outside) cuts += 1;
    }
    return { cuts, whole };
  };
  const clamp = (x: number) => Math.min(Math.max(x, 0), canvasW - width);
  const candidates = [
    at.x,
    ...level.flatMap((key) => [key.left - MARGIN, key.right + MARGIN - width]),
  ]
    .map(clamp)
    .filter(
      (x) =>
        Math.abs(x - at.x) <= width / 2 &&
        (!entry || (entry.left >= x - 0.5 && entry.right <= x + width + 0.5)),
    );
  let best = at.x;
  let bestScore = score(at.x);
  for (const x of candidates) {
    const next = score(x);
    if (
      next.cuts < bestScore.cuts ||
      (next.cuts === bestScore.cuts &&
        (next.whole > bestScore.whole ||
          (next.whole === bestScore.whole &&
            Math.abs(x - at.x) < Math.abs(best - at.x))))
    ) {
      best = x;
      bestScore = next;
    }
  }
  return { x: best, y: at.y, cuts: bestScore.cuts };
}

/** A mask that fades the frame's cut sides, so a channel cut short at the
 *  edge reads as "more beyond", not as a broken line. */
export function edgeFade(
  cut: DiagramFrame["cut"],
  fade = 40,
): string | undefined {
  const along = (from: boolean, to: boolean, direction: string) =>
    `linear-gradient(${direction}, ${from ? "transparent" : "#000"}, #000 ${
      from ? fade : 0
    }px, #000 calc(100% - ${to ? fade : 0}px), ${to ? "transparent" : "#000"})`;
  if (!cut.top && !cut.right && !cut.bottom && !cut.left) return undefined;
  return `${along(cut.left, cut.right, "to right")}, ${along(
    cut.top,
    cut.bottom,
    "to bottom",
  )}`;
}

/** The element's inner width (less `pad` each side), kept up to date. */
export function useInnerWidth(
  ref: RefObject<HTMLElement | null>,
  pad: number,
): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth - pad * 2);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, pad]);
  return width;
}
