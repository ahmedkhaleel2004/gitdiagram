import type { MeasureKind } from "./carved-geometry";
import { MEASURE_KINDS, type TextWidths } from "~/features/diagram/text-widths";

import styles from "./carved-diagram.module.css";

/*
 * Many texts' widths for one layout. createTextMeasure (text-measure.ts)
 * writes each text into the same probe and reads it back, so every text
 * makes the browser lay out again; here each text gets an element of its
 * own, all are put in the page at once and then read.
 *
 * Kept apart from text-measure.ts, and its probe copied here, because that
 * file is part of the diagram layout version: any change there lays every
 * stored diagram out again (scripts/diagram-layout-version.mjs). A test
 * keeps the two probes the same.
 */

/** A text in the element createTextMeasure would measure it in. */
function probe(kind: MeasureKind, text: string) {
  const wrapper = document.createElement("div");
  const element = document.createElement(
    kind === "title" ? "b" : kind === "file" ? "small" : "span",
  );
  if (kind === "title" || kind === "file") wrapper.className = styles.tile!;
  else
    element.className = (kind === "label" ? styles.label : styles.groupName)!;
  wrapper.style.cssText = "position:static;display:block;padding:0";
  element.style.cssText =
    "position:static;display:inline-block;padding:0;overflow:visible";
  element.textContent = text;
  wrapper.appendChild(element);
  return { wrapper, element };
}

/**
 * This browser's own widths for every text in `widths`, at its size. Only
 * once the diagram's fonts are in (useTextMeasure has answered).
 */
export function measureTogether(widths: TextWidths): TextWidths {
  const host = document.createElement("div");
  host.className = [styles.measure, styles.plane].filter(Boolean).join(" ");
  host.style.setProperty("--carve-text", String(widths.size));
  host.setAttribute("aria-hidden", "true");
  host.style.contain = "layout style";
  const probes = MEASURE_KINDS.flatMap((kind) =>
    Array.from(widths[kind].keys(), (text) => {
      const { wrapper, element } = probe(kind, text);
      host.appendChild(wrapper);
      return { kind, text, element };
    }),
  );
  const measured: TextWidths = {
    size: widths.size,
    title: new Map(),
    file: new Map(),
    label: new Map(),
    group: new Map(),
  };
  document.body.appendChild(host);
  for (const { kind, text, element } of probes)
    measured[kind].set(text, element.getBoundingClientRect().width);
  host.remove();
  return measured;
}
