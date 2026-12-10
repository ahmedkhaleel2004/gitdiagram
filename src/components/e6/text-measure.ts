import type { Measure, MeasureKind } from "./carved-geometry";

/*
 * Measures text the way the carved diagram draws it: each probe sits where
 * the real text does (a key's name and file line, a label, a group name),
 * so it takes the same fonts and styles. The site measures with it
 * (carved-diagram.tsx), and so does the page that lays public diagrams out
 * on the server (src/features/diagram/layout-engine.ts), with the same
 * styles and fonts: its widths are stored with the layout
 * (src/features/diagram/text-widths.ts).
 */

/** The carved diagram's classes the probes take (carved-diagram.module.css). */
export interface MeasureStyles {
  measure?: string;
  plane?: string;
  tile?: string;
  label?: string;
  groupName?: string;
}

const MAX_CACHE = 4_000;

/**
 * A probe's font, for document.fonts.load. Not its `font`: that is empty
 * whenever a longhand has no shorthand form (a font-stretch, a width axis),
 * and loads nothing.
 */
function probeFont(probe: HTMLElement): string {
  const style = getComputedStyle(probe);
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

/**
 * A measure at text size `size` (`--carve-text`), once the probes' fonts
 * are in (for `sample`'s characters too, when given: a font split by
 * script loads each part as text needs it). Its probes stay in the page.
 */
export function createTextMeasure(
  styles: MeasureStyles,
  size = 1,
  sample?: string,
): Promise<Measure> {
  const host = document.createElement("div");
  host.className = [styles.measure, styles.plane].filter(Boolean).join(" ");
  host.style.setProperty("--carve-text", String(size));
  host.setAttribute("aria-hidden", "true");
  host.style.contain = "layout style";
  document.body.appendChild(host);

  const probe = (kind: MeasureKind) => {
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
    wrapper.appendChild(element);
    host.appendChild(wrapper);
    return element;
  };
  const probes: Record<MeasureKind, HTMLElement> = {
    title: probe("title"),
    file: probe("file"),
    label: probe("label"),
    group: probe("group"),
  };

  const fontPromises: Promise<unknown>[] = [];
  if (typeof document.fonts?.load === "function") {
    for (const p of Object.values(probes))
      fontPromises.push(document.fonts.load(probeFont(p), sample));
    if (document.fonts.ready) fontPromises.push(document.fonts.ready);
  }

  return Promise.allSettled(fontPromises).then(() => {
    const cache = new Map<string, number>();
    const fn: Measure = (text: string, kind: MeasureKind) => {
      if (!host.isConnected) document.body.appendChild(host);
      const key = `${kind}\u0000${text}`;
      let width = cache.get(key);
      if (width === undefined) {
        const probeEl = probes[kind];
        probeEl.textContent = text;
        width = probeEl.getBoundingClientRect().width;
        if (cache.size >= MAX_CACHE) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, width);
      }
      return width;
    };
    fn.size = size;
    return fn;
  });
}
