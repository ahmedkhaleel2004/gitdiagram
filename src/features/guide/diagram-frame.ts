"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

import type {
  CarvedGeometry,
  Measure,
  Rect,
} from "~/components/e6/carved-geometry";
import {
  CANVAS_PAD,
  canvasSize,
  pickCarveScale,
} from "~/components/mermaid-diagram-carving";
import { carveForViewer } from "~/components/mermaid-diagram-layout";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import {
  frameDiagram as frameShowcase,
  frameFew,
  shownBox,
} from "~/features/home/frame";

/**
 * How a stored diagram sits in a still frame `width` pixels wide: whole
 * and centred when it reads at `readable` or larger; otherwise a crop at
 * `cropZoom`, chosen the way the home page chooses its showcase: whole
 * groups and whole keys only, the channels between them, every edge of the
 * frame in a gap (nothing cut in half, no name sliced at the rim). The
 * frame then hugs what shows. With `leads`, a channel from a key on show
 * to a part out of the frame stays, running off a softly faded edge, so
 * the crop reads as a window on something larger.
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
  /** Sides a channel runs off (faded at the edge). */
  cut: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  cropped: boolean;
  /** Keys on show. */
  shown: number;
  /** Parts out of view (the renderer leaves them out). */
  hidden?: ReadonlySet<string>;
}

/** Room between what shows and the frame's edge, in drawing pixels. */
const MARGIN = 16;

export function frameDiagram(
  layout: CarvedLayout,
  measure: Measure,
  width: number,
  {
    readable,
    cropZoom,
    maxHeight,
    cropHeight = maxHeight,
    minKeys = 4,
    leads = true,
    crop = false,
  }: {
    readable: number;
    cropZoom: number;
    /** The tallest the whole diagram may be shown. */
    maxHeight: number;
    /** The tallest a crop may be (it needs less room). */
    cropHeight?: number;
    /** A crop showing fewer keys tries a smaller zoom first. */
    minKeys?: number;
    /** Keep channels that run out of the frame from a key on show. */
    leads?: boolean;
    /** Always a crop, even when the whole diagram reads. */
    crop?: boolean;
  },
): DiagramFrame {
  const scale = pickCarveScale(layout, measure, width, maxHeight);
  const geometry = carveForViewer(layout, scale, measure);
  const size = canvasSize(geometry);
  const fit = Math.min(1, width / size.width, maxHeight / size.height);
  const none = { top: false, right: false, bottom: false, left: false };
  if (!crop && fit >= readable) {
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
  // A little smaller when the first zoom shows too few keys.
  const zooms = [cropZoom, cropZoom * 0.92, cropZoom * 0.85].filter(
    (zoom, index) => index === 0 || zoom >= readable * 0.95,
  );
  const tries = zooms.map((zoom) => {
    const viewW = width / zoom;
    const tallest = cropHeight / zoom;
    const area = {
      left: MARGIN,
      right: viewW - MARGIN,
      top: MARGIN,
      bottom: tallest - MARGIN,
    };
    const count = (frame: { hidden: Set<string> }) =>
      geometry.tiles.filter((tile) => !frame.hidden.has(tile.id)).length;
    let frame = frameShowcase(geometry, area, { measure });
    // Too narrow for whole groups: the best handful of connected keys,
    // as the home page shows on a phone.
    if (count(frame) < minKeys) {
      const few = frameFew(geometry, area, { measure });
      if (count(few) > count(frame)) frame = few;
    }
    return { zoom, viewW, tallest, frame, keys: count(frame) };
  });
  const best =
    tries.find((attempt) => attempt.keys >= minKeys) ??
    tries.reduce((a, b) => (b.keys > a.keys ? b : a));
  const { zoom, viewW, tallest } = best;
  const hidden = new Set(best.frame.hidden);
  const box = shownBox(geometry, hidden);
  // The frame hugs what shows: as tall as it, centred across.
  const viewH = box ? Math.min(tallest, box.h + MARGIN * 2) : tallest;
  const tx = box
    ? box.w <= viewW - MARGIN * 2
      ? (viewW - box.w) / 2 - box.x
      : best.frame.tx
    : best.frame.tx;
  const ty = box ? MARGIN - box.y : best.frame.ty;
  const cut = leads
    ? keepLeads(geometry, hidden, { tx, ty, w: viewW, h: viewH })
    : none;
  return {
    geometry,
    size,
    zoom,
    x: CANVAS_PAD - geometry.bounds.x0 - tx,
    y: CANVAS_PAD - geometry.bounds.y0 - ty,
    height: Math.ceil(viewH * zoom),
    cut,
    cropped: true,
    shown: geometry.tiles.filter((tile) => !hidden.has(tile.id)).length,
    hidden,
  };
}

/** The points along a channel's route, every few pixels. */
function routePoints(d: string): [number, number][] {
  const numbers = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const corners: [number, number][] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2)
    corners.push([numbers[i]!, numbers[i + 1]!]);
  const points: [number, number][] = [];
  for (let i = 0; i < corners.length; i++) {
    const [x1, y1] = corners[i]!;
    const [x0, y0] = corners[i - 1] ?? corners[i]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
    for (let step = 1; step <= steps; step++)
      points.push([
        x0 + ((x1 - x0) * step) / steps,
        y0 + ((y1 - y0) * step) / steps,
      ]);
  }
  return points;
}

/**
 * Shows the channels that run from a key on show to a part wholly out of
 * the frame, when their name (if any) sits wholly in the frame and their
 * route crosses nothing that was left out. Says which sides they run off.
 */
function keepLeads(
  geometry: CarvedGeometry,
  hidden: Set<string>,
  view: { tx: number; ty: number; w: number; h: number },
): DiagramFrame["cut"] {
  const cut = { top: false, right: false, bottom: false, left: false };
  const at = (rect: Rect) => ({
    x0: rect.x + view.tx,
    y0: rect.y + view.ty,
    x1: rect.x + rect.w + view.tx,
    y1: rect.y + rect.h + view.ty,
  });
  const within = (rect: Rect, pad = 0) => {
    const r = at(rect);
    return (
      r.x0 >= pad && r.y0 >= pad && r.x1 <= view.w - pad && r.y1 <= view.h - pad
    );
  };
  const outside = (rect: Rect) => {
    const r = at(rect);
    return r.x1 <= 0 || r.y1 <= 0 || r.x0 >= view.w || r.y0 >= view.h;
  };
  const tiles = new Map(geometry.tiles.map((tile) => [tile.id, tile]));
  const labels = new Map(geometry.labels.map((label) => [label.id, label]));
  // What was left out but would still be seen in the frame: a channel
  // over its place would run across an empty hole.
  const ghosts: Rect[] = [
    ...geometry.tiles.filter((t) => hidden.has(t.id) && !outside(t)),
    ...geometry.labels.filter((l) => hidden.has(l.id) && !outside(l)),
    ...geometry.pockets
      .filter((p) => hidden.has(p.id) && !outside(p.labelBox))
      .map((p) => p.labelBox),
  ];
  const shownKeys = geometry.tiles.filter((t) => !hidden.has(t.id));
  for (const groove of geometry.grooves) {
    if (!hidden.has(groove.id)) continue;
    const from = tiles.get(groove.from);
    const to = tiles.get(groove.to);
    if (!from || !to) continue;
    const fromShown = !hidden.has(from.id);
    const toShown = !hidden.has(to.id);
    if (fromShown === toShown) continue;
    if (!outside(fromShown ? to : from)) continue;
    const label = labels.get(groove.id);
    if (label && !within(label, 4)) continue;
    const points = routePoints(groove.d).map(
      ([x, y]) => [x + view.tx, y + view.ty] as const,
    );
    const hits = (rect: Rect, pad: number) => {
      const r = at(rect);
      return points.some(
        ([x, y]) =>
          x > r.x0 - pad && x < r.x1 + pad && y > r.y0 - pad && y < r.y1 + pad,
      );
    };
    if (ghosts.some((ghost) => hits(ghost, 2))) continue;
    // Nor across a key on show other than its own.
    if (
      shownKeys.some(
        (key) => key.id !== groove.from && key.id !== groove.to && hits(key, 0),
      )
    )
      continue;
    hidden.delete(groove.id);
    for (const [x, y] of points) {
      if (x < 0) cut.left = true;
      if (x > view.w) cut.right = true;
      if (y < 0) cut.top = true;
      if (y > view.h) cut.bottom = true;
    }
  }
  return cut;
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
