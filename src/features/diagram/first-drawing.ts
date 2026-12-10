import {
  chooseCompact,
  compactCandidates,
  FIRST_DRAWING_ROOMS,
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
 */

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
  | { drawing: FirstDrawing; problem?: undefined }
  | { drawing?: undefined; problem: string };

/**
 * The first drawing of `chart` (its Mermaid source) from its stored layout
 * record, or why there is none. Everything stored is checked as strictly
 * as a layout the viewer fetches (layout-check.ts, text-widths.ts).
 */
export function prepareFirstDrawing(
  stored: { layout: unknown; text?: unknown },
  chart: string,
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
  let candidates: CompactCandidate[];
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
