import type {
  CarvedGeometry,
  Measure,
  MeasureKind,
} from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

import {
  frameDiagram,
  shownBox,
  type FrameArea,
  type ScoredFrame,
} from "./frame";
import { carveShowcase, clearShownGroupNames } from "./showcase";

/*
 * Which of an example's carvings the home page shows in a slab. Pure: it
 * runs in a worker (carve.worker.ts) or, a step at a time, on the page
 * (carvings.ts), with the same answer.
 */

const DESK_SCALES = [0.6, 0.55, 0.5, 0.45];
/** How far apart the rows may be pulled to make room for channel names. */
const STRETCHES = [1, 1.2];
/** Score given up per unit of stretch: a little air is fine, a lot of it
 *  costs keys. */
const STRETCH_COST = 30;
/** Score given up when the names settle wherever on their channels
 *  instead of on the drops into their parts (showcase.ts): about one
 *  channel's worth, so the tidier carving wins unless it costs more. */
const LOOSE_NAMES_COST = 4;
/** Score given up per unit of scale: shrinking by 0.05 must buy about
 *  three keys. */
const SHRINK_COST = 600;

export interface Carving {
  geometry: CarvedGeometry;
  frame: ScoredFrame;
  score: number;
  /** How far apart its rows were pulled, whether its names went on their
   *  drops first, and what its scale and spacing cost in the score. */
  stretch: number;
  dropsFirst: boolean;
  cost: number;
}

/** What to carve, and the slab it is for. */
export interface CarveJob {
  layout: CarvedLayout;
  /** The group worth showing first (examples.ts). */
  focusGroup: string;
  /** Where whole keys are framed. */
  area: FrameArea;
  stacked: boolean;
}

/**
 * The example carved at a few scales and row spacings (text keeps its
 * size; only the spacing changes), keeping the one that frames best in
 * this slab. It yields between its steps, so a page can draw a frame or
 * answer a click there.
 */
export function* carveSteps(
  { layout, focusGroup, area, stacked }: CarveJob,
  measure: Measure,
): Generator<void, Carving> {
  const scales = DESK_SCALES;
  let best: Carving | null = null;
  for (const scale of scales) {
    for (const stretch of STRETCHES) {
      let framesFocus = false;
      for (const dropsFirst of [true, false]) {
        // The looser carving only where the tidy one can't frame the
        // chosen group whole (it is shorter, so it may).
        if (!dropsFirst && framesFocus) continue;
        // Named, uncrossed channels only (see showcase.ts).
        const geometry = carveShowcase(layout, {
          scale,
          stretch,
          measure,
          dropsFirst,
        });
        yield;
        const framed = frameDiagram(geometry, area, { focusGroup, measure });
        yield;
        framesFocus =
          geometry.pockets.some(({ id }) => id === focusGroup) &&
          !framed.hidden.has(focusGroup);
        const score =
          framed.score -
          (scales[0]! - scale) * SHRINK_COST -
          (stretch - 1) * STRETCH_COST -
          (dropsFirst ? 0 : LOOSE_NAMES_COST);
        if (!best || score > best.score)
          best = {
            geometry,
            frame: framed,
            score,
            stretch,
            dropsFirst,
            cost: framed.score - score,
          };
      }
    }
  }
  if (!best) throw new Error("No scale to carve at.");
  // Carved again with only the channels between the keys on show, so
  // channels running off the crop don't crowd the names of those in it.
  const { hidden } = best.frame;
  const keys = new Set(
    best.geometry.tiles
      .filter((tile) => !hidden.has(tile.id))
      .map((tile) => tile.id),
  );
  const geometry = carveShowcase(layout, {
    scale: best.geometry.scale,
    stretch: best.stretch,
    measure,
    keys,
    dropsFirst: best.dropsFirst,
  });
  yield;
  const frame = frameDiagram(geometry, area, { focusGroup, measure });
  yield;
  const score = frame.score - best.cost;
  // Only when it still frames all those keys: carved for them, it may
  // crop well somewhere else without their channels.
  const kept = geometry.tiles.every(
    (tile) => !keys.has(tile.id) || !frame.hidden.has(tile.id),
  );
  if (kept && score >= best.score) best = { ...best, geometry, frame, score };
  // A tablet's relief fits to what shows: set it at the top.
  const box = stacked ? shownBox(best.geometry, best.frame.hidden) : null;
  if (box)
    best = {
      ...best,
      frame: { ...best.frame, ty: Math.round(area.top - box.y) },
    };
  return {
    ...best,
    geometry: clearShownGroupNames(best.geometry, best.frame.hidden),
  };
}

/** The same, in one go. */
export function carveBest(job: CarveJob, measure: Measure): Carving {
  const steps = carveSteps(job, measure);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export type TextWidth = [kind: MeasureKind, text: string, width: number];

/** The width of every text the carving of a layout asks for. */
export function widthsFor(layout: CarvedLayout, measure: Measure): TextWidth[] {
  const texts = new Map<string, [MeasureKind, string]>();
  const add = (kind: MeasureKind, text: string | null) => {
    if (text !== null) texts.set(`${kind}\0${text}`, [kind, text]);
  };
  for (const node of layout.nodes) {
    add("title", node.title);
    // And its words: whether one had to be cut short (frame.ts).
    for (const word of node.title.split(/\s+/)) add("title", word);
    add("file", node.file);
  }
  for (const label of layout.labels) add("label", label.text);
  for (const group of layout.groups) add("group", group.label);
  return [...texts.values()].map(([kind, text]) => [
    kind,
    text,
    measure(text, kind),
  ]);
}

/** Those widths as a measure, where there is no page to measure on. */
export function measureFrom(
  widths: readonly TextWidth[],
  size: number | undefined,
): Measure {
  const known = new Map(
    widths.map(([kind, text, width]) => [`${kind}\0${text}`, width]),
  );
  const measure: Measure = (text, kind) => {
    const width = known.get(`${kind}\0${text}`);
    if (width === undefined)
      throw new Error(`No width was sent for the ${kind} "${text}".`);
    return width;
  };
  measure.size = size;
  return measure;
}
