import type { Measure, MeasureKind } from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "./carved-layout";

/*
 * The widths of a diagram's text as the repository page draws it, measured
 * ahead of time with its layout (in headless Chromium, in the site's own
 * fonts and the carved diagram's own styles: public/diagram-layout/
 * engine.html) and stored with it. With them the server carves the page's
 * first drawing (src/components/generation/diagram-poster.tsx) and the
 * viewer draws without waiting for fonts or measuring anything; it checks
 * them against this browser's own measure once it is idle.
 *
 * Only the text a carving can ask about is kept: every name, file, label
 * and group name, and each file name's halves at each place it may break
 * onto two lines (wrapFiles in mermaid-diagram-layout.ts).
 */

export const MEASURE_KINDS: readonly MeasureKind[] = [
  "title",
  "file",
  "label",
  "group",
];

/** As stored: pairs, so no text is ever an object's key. */
export interface StoredTextWidths {
  /** The text size measured at (VIEWER_TEXT). */
  size: number;
  widths: Record<MeasureKind, [string, number][]>;
}

/** Where a file name may break (FILE_BREAK in mermaid-diagram-layout.ts). */
const FILE_BREAK = /(?<=[/_.-])/;

/** Every text of `layout` a carving may measure, by kind. */
export function textsToMeasure(
  layout: CarvedLayout,
): Record<MeasureKind, string[]> {
  const sets: Record<MeasureKind, Set<string>> = {
    title: new Set(),
    file: new Set(),
    label: new Set(),
    group: new Set(),
  };
  for (const node of layout.nodes) {
    sets.title.add(node.title);
    if (!node.file) continue;
    sets.file.add(node.file);
    const parts = node.file.split(FILE_BREAK);
    let first = "";
    for (let i = 0; i < parts.length - 1; i++) {
      first += parts[i];
      sets.file.add(first);
      sets.file.add(node.file.slice(first.length));
    }
  }
  for (const label of layout.labels) sets.label.add(label.text);
  for (const group of layout.groups) sets.group.add(group.label);
  return {
    title: [...sets.title],
    file: [...sets.file],
    label: [...sets.label],
    group: [...sets.group],
  };
}

export type TextWidths = Record<MeasureKind, Map<string, number>> & {
  size: number;
};

// Far past any real text (a name is a few hundred pixels), small enough
// that a broken file never makes a carving do something absurd.
const MAX_WIDTH = 20_000;
const MAX_TEXT = 2000;
const MAX_ENTRIES = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type TextWidthsCheck =
  | { widths: TextWidths; problem?: undefined }
  | { widths?: undefined; problem: string };

/**
 * `value` (stored text widths) as a table for `layout`, at text size
 * `size`, or why it is not one: every entry a text and a sane width, and
 * every text a carving of `layout` may ask about present.
 */
export function checkTextWidths(
  value: unknown,
  layout: CarvedLayout,
  size: number,
): TextWidthsCheck {
  if (!isRecord(value) || !isRecord(value.widths))
    return { problem: "no text widths" };
  if (value.size !== size) return { problem: "text widths at another size" };
  const widths = { size } as TextWidths;
  let entries = 0;
  for (const kind of MEASURE_KINDS) {
    const list = value.widths[kind];
    if (!Array.isArray(list)) return { problem: `no ${kind} widths` };
    entries += list.length;
    if (entries > MAX_ENTRIES) return { problem: "too many text widths" };
    const table = new Map<string, number>();
    for (const entry of list) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        entry[0].length > MAX_TEXT ||
        typeof entry[1] !== "number" ||
        !Number.isFinite(entry[1]) ||
        entry[1] < 0 ||
        entry[1] > MAX_WIDTH
      )
        return { problem: `bad ${kind} width` };
      table.set(entry[0], entry[1]);
    }
    widths[kind] = table;
  }
  const needed = textsToMeasure(layout);
  for (const kind of MEASURE_KINDS)
    for (const text of needed[kind])
      if (!widths[kind].has(text)) return { problem: `no width for a ${kind}` };
  return { widths };
}

/** The table as stored (only the texts `layout` needs). */
export function storedTextWidths(
  widths: TextWidths,
  layout: CarvedLayout,
): StoredTextWidths {
  const needed = textsToMeasure(layout);
  const stored = { size: widths.size, widths: {} } as StoredTextWidths;
  for (const kind of MEASURE_KINDS)
    stored.widths[kind] = needed[kind].map((text) => [
      text,
      widths[kind].get(text)!,
    ]);
  return stored;
}

/**
 * A measure that reads `widths`. Asked about a text it does not hold (the
 * carving code asks about text it did not when the widths were measured),
 * it throws: a carving is never made from a guessed width.
 */
export function widthsMeasure(widths: TextWidths): Measure {
  const measure: Measure = (text, kind) => {
    const width = widths[kind].get(text);
    if (width === undefined)
      throw new Error(
        `No stored width for a ${kind} ("${text.slice(0, 40)}").`,
      );
    return width;
  };
  measure.size = widths.size;
  return measure;
}

/**
 * The largest difference between `widths` and `measure` (this browser's
 * own), over every text in the table, and the text it is for.
 */
export function widthsDrift(
  widths: TextWidths,
  measure: Measure,
): { drift: number; text: string | null } {
  let drift = 0;
  let text: string | null = null;
  for (const kind of MEASURE_KINDS)
    for (const [each, width] of widths[kind]) {
      const difference = Math.abs(measure(each, kind) - width);
      if (difference > drift) {
        drift = difference;
        text = each;
      }
    }
  return { drift, text };
}
