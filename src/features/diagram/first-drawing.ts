import {
  chooseCompact,
  COMPACT_SCALES,
  compactCandidates,
  FIRST_DRAWING_ROOMS,
  ROW_STRETCHES,
  VIEWER_TEXT,
  type CompactCandidate,
} from "~/components/mermaid-diagram-carving";
import type { CarvedLayout } from "./carved-layout";
import { checkLayout } from "./layout-check";
import { sanitizeMermaidSourceForRender } from "./mermaid-security";
import {
  checkTextWidths,
  storedTextWidths,
  widthsMeasure,
  type StoredTextWidths,
} from "./text-widths";

/*
 * A public diagram's first drawing: what the repository page's server
 * needs to draw the diagram into its HTML (diagram-poster.tsx), so it shows
 * at first paint, and what the viewer needs to take over without laying
 * out, measuring or carving 35 ways: the stored layout and text widths
 * (src/server/diagram-layout/), checked, and every carving the viewer
 * weighs, with the ones the server draws for a phone and for a desk.
 *
 * Working the carvings out is most of a page's render (up to 0.3 s of CPU),
 * and they depend on nothing but the stored layout, its text widths and this
 * code, so they are stored with the layout too, for one version of the code
 * (scripts/diagram-carving-version.mjs).
 */

/** The carvings as stored with the layout they were worked out from. */
export interface StoredCarvings {
  /** The carving code's version (DIAGRAM_CARVING_VERSION). */
  version: string;
  candidates: CompactCandidate[];
}

export interface FirstDrawing {
  layout: CarvedLayout;
  text: StoredTextWidths;
  /** Every carving the viewer weighs (compactCandidates), without geometry. */
  candidates: CompactCandidate[];
  /** The candidates drawn for FIRST_DRAWING_ROOMS.phone and .desk. */
  phone: number;
  desk: number;
}

export type FirstDrawingResult =
  | {
      drawing: FirstDrawing;
      /** Why the carvings were worked out here, or null: the stored ones. */
      carved: string | null;
      problem?: undefined;
    }
  | { drawing?: undefined; problem: string };

// Far past any drawing (a layout's coordinates end at a million).
const MAX_SIDE = 1e8;
const MAX_FLAWS = 1e8;

const isCount = (value: unknown, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;

/**
 * The stored carvings of `layout`, rebuilt from the checked fields, or why
 * they cannot be used: every spacing this code weighs, in its order (the
 * viewer picks one by its place), with whole, possible numbers.
 */
function checkCarvings(
  value: unknown,
  layout: CarvedLayout,
  version: string,
): { candidates: CompactCandidate[] } | { problem: string } {
  if (value === undefined) return { problem: "none stored" };
  if (typeof value !== "object" || value === null)
    return { problem: "not an object" };
  const stored = value as Record<keyof StoredCarvings, unknown>;
  if (!version || stored.version !== version)
    return { problem: "another version" };
  const list = stored.candidates;
  if (
    !Array.isArray(list) ||
    list.length !== ROW_STRETCHES.length * COMPACT_SCALES.length
  )
    return { problem: "bad list" };
  const parts = layout.nodes.length;
  const candidates: CompactCandidate[] = [];
  for (const stretch of ROW_STRETCHES)
    for (const scale of COMPACT_SCALES) {
      const each = list[candidates.length] as Partial<CompactCandidate> | null;
      if (
        typeof each !== "object" ||
        each === null ||
        each.scale !== scale ||
        each.stretch !== stretch ||
        !isCount(each.width, MAX_SIDE) ||
        !isCount(each.height, MAX_SIDE) ||
        each.width === 0 ||
        each.height === 0 ||
        !isCount(each.flaws, MAX_FLAWS) ||
        !isCount(each.labels, layout.labels.length) ||
        !isCount(each.folds, parts) ||
        !isCount(each.wraps, parts) ||
        !isCount(each.cuts, parts)
      )
        return { problem: "bad carving" };
      // In compactCandidates' own order: the page's bytes stay the same.
      candidates.push({
        scale,
        stretch,
        width: each.width,
        height: each.height,
        flaws: each.flaws,
        labels: each.labels,
        folds: each.folds,
        wraps: each.wraps,
        cuts: each.cuts,
      });
    }
  return { candidates };
}

/**
 * The first drawing of `chart` (its Mermaid source) from its stored layout
 * record, or why there is none. Everything stored is checked as strictly
 * as a layout the viewer fetches (layout-check.ts, text-widths.ts). Its
 * carvings are the stored ones when they are `carvingVersion`'s, or else
 * worked out here.
 */
export function prepareFirstDrawing(
  stored: { layout: unknown; text?: unknown; carvings?: unknown },
  chart: string,
  carvingVersion = "",
): FirstDrawingResult {
  const checked = checkLayout(
    stored.layout,
    sanitizeMermaidSourceForRender(chart),
  );
  if (!checked.layout) return { problem: `layout: ${checked.problem}` };
  const layout = checked.layout;
  if (stored.text === undefined) return { problem: "no text widths" };
  const text = checkTextWidths(stored.text, layout, VIEWER_TEXT);
  if (!text.widths) return { problem: text.problem };
  const kept = checkCarvings(stored.carvings, layout, carvingVersion);
  let candidates: CompactCandidate[];
  if ("candidates" in kept) candidates = kept.candidates;
  else
    try {
      candidates = compactCandidates(layout, widthsMeasure(text.widths)).map(
        ({ geometry: _geometry, ...candidate }) => candidate,
      );
    } catch (error) {
      return {
        problem: `carving: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  const { phone, desk } = FIRST_DRAWING_ROOMS;
  return {
    carved: "candidates" in kept ? null : kept.problem,
    drawing: {
      layout,
      // Rebuilt from the checked entries only.
      text: storedTextWidths(text.widths, layout),
      candidates,
      phone: chooseCompact(candidates, phone.width, phone.height),
      desk: chooseCompact(candidates, desk.width, desk.height),
    },
  };
}
