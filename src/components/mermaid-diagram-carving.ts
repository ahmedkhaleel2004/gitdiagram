import type { CarvedGeometry, Measure } from "~/components/e6/carved-geometry";
import {
  carveForViewer,
  carvingFlaws,
  stretchRows,
} from "~/components/mermaid-diagram-layout";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

/*
 * How the repository page's viewer carves a diagram: the spacing and row
 * stretch it picks for the room it has. Pure (no React, no DOM), so the
 * server carves with it too: the page's first drawing
 * (src/components/generation/diagram-poster.tsx).
 */

/** Room around the drawing, so rims and shadows are never cut. */
export const CANVAS_PAD = 18;
/** A key's name, in CSS pixels at the standard text size
 *  (carved-diagram.module.css). */
export const TITLE_SIZE = 12.5;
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
export const COMPACT_SCALES = [0.8, 0.72, 0.66, 0.6, 0.54, 0.48, 0.42];
export const ROW_STRETCHES = [1, 1.25, 1.5, 1.8, 2.2];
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
  const candidates = compactCandidates(layout, measure);
  const chosen = candidates[chooseCompact(candidates, width, maxHeight)]!;
  return {
    scale: chosen.scale,
    stretch: chosen.stretch,
    geometry: chosen.geometry,
  };
}

/** One compact carving, as pickCompactCarving weighs it. */
export interface CompactCandidate {
  scale: number;
  stretch: number;
  /** canvasSize of its geometry. */
  width: number;
  height: number;
  flaws: number;
  labels: number;
  folds: number;
  wraps: number;
  cuts: number;
}

/**
 * Every carving pickCompactCarving weighs, with what it weighs them by.
 * None of it depends on the room: chooseCompact picks one for a room
 * without carving anything (the server sends these with the page's first
 * drawing, so a phone never carves 35 times to pick).
 */
export function compactCandidates(
  layout: CarvedLayout,
  measure: Measure,
): (CompactCandidate & { geometry: CarvedGeometry })[] {
  return ROW_STRETCHES.flatMap((stretch) => {
    const stretched = stretchRows(layout, stretch);
    return COMPACT_SCALES.map((scale) => {
      const geometry = carveForViewer(stretched, scale, measure);
      return {
        scale,
        stretch,
        geometry,
        ...canvasSize(geometry),
        ...carvingCost(geometry, measure),
      };
    });
  });
}

/** The carving of `layout` a candidate stands for. */
export function carveCandidate(
  layout: CarvedLayout,
  candidate: Pick<CompactCandidate, "scale" | "stretch">,
  measure: Measure,
): CarvedGeometry {
  return carveForViewer(
    stretchRows(layout, candidate.stretch),
    candidate.scale,
    measure,
  );
}

/** Which of `candidates` (compactCandidates) pickCompactCarving picks for a
 *  room `width` across and `maxHeight` tall: its index. */
export function chooseCompact(
  candidates: readonly CompactCandidate[],
  width: number,
  maxHeight: number,
): number {
  const carvings = candidates.map((candidate, index) => {
    const zoom = Math.min(1, width / candidate.width);
    return {
      ...candidate,
      index,
      zoom,
      tall: candidate.height * zoom > maxHeight,
    };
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
  return best?.index ?? 0;
}

/** A key as the page lays it out, in whole pixels (offsetLeft and co.). */
export interface CropKey {
  x: number;
  y: number;
  w: number;
  h: number;
  /** An entry key (depth 0): counts three times. */
  entry: boolean;
}

/** The poster and live viewer use the same crop without measuring the DOM. */
export function carvedCrop(geometry: CarvedGeometry, w: number, h: number) {
  const { width, height } = canvasSize(geometry);
  // As the page lays the keys out: offsetLeft and co., in whole pixels.
  const keys = geometry.tiles.map((tile) => {
    const x = Math.round(tile.x);
    const y = Math.round(tile.y);
    return {
      x,
      y,
      w: Math.round(tile.x + tile.w) - x,
      h: Math.round(tile.y + tile.h) - y,
      entry: tile.depth === 0,
    };
  });
  return bestCropOf(keys, w, h, width, height);
}

/**
 * The window `w` by `h` (the canvas's own units) over the carved canvas
 * (`width` by `height`) that holds the most whole keys, counting an entry
 * key three times; of equals, the highest, then the leftmost. Where a
 * phone's room opens on a drawing too big for it (use-mermaid-viewport.ts).
 */
export function bestCropOf(
  given: readonly CropKey[],
  w: number,
  h: number,
  width: number,
  height: number,
) {
  const keys = given.map((key) => ({ ...key, worth: key.entry ? 3 : 1 }));
  const MARGIN = 16;
  // Clear of the room's faded sides and foot (mermaid-diagram.module.css).
  const CLEAR = 36;
  const clampX = (x: number) => Math.max(0, Math.min(width - w, x));
  const clampY = (y: number) => Math.max(0, Math.min(height - h, y));
  const xs = new Set([
    0,
    ...keys.flatMap((k) =>
      [k.x - MARGIN - CLEAR, k.x + k.w / 2 - w / 2].map(clampX),
    ),
  ]);
  const ys = new Set([0, ...keys.map((k) => clampY(k.y - MARGIN * 3))]);
  let best = { x: 0, y: 0, score: -1 };
  for (const y of ys)
    for (const x of xs) {
      let score = 0;
      for (const k of keys)
        if (
          k.x >= x + CLEAR &&
          k.y >= y &&
          k.x + k.w <= x + w - CLEAR &&
          k.y + k.h <= y + h - CLEAR * 2
        )
          score += k.worth;
      if (
        score > best.score ||
        (score === best.score && (y < best.y || (y === best.y && x < best.x)))
      )
        best = { x, y, score };
    }
  return best;
}

/**
 * The rooms the server carves a repository page's first drawing for
 * (src/features/diagram/first-drawing.ts), as the viewer would pick:
 * - phone: a 402 by 874 window (an iPhone 16 Pro), where the room is 350
 *   across (the page's 12px sides and the slab's 14px) and 612 tall (70%
 *   of the window: PHONE_ROOM_SHARE in mermaid-diagram.tsx);
 * - desk: a window 1440 or wider, where the viewer is 1392 across (the
 *   page's widest, less its sides) less its fit padding, and the frame may
 *   grow to MAX_FRAME_HEIGHT less its padding and keys.
 * Another room may carve differently: the viewer then carves its own.
 */
export const FIRST_DRAWING_ROOMS = {
  phone: { width: 350, height: 612 },
  desk: { width: 1392 - 48, height: 2600 - 48 - 40 },
} as const;
