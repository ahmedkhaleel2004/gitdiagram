import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { checkLayout } from "~/features/diagram/layout-check";

/*
 * The diagram viewer's layouts, kept in this browser: laying a diagram out
 * (compute-layout.ts) is seconds of work on a phone, and a stored layout
 * (stored-layout.ts) is a request. A diagram seen before (a reload, Back, a
 * returning visitor) draws from here instead.
 *
 * A layout is kept for exactly what it came from: the diagram's text, this
 * browser (its user agent: Mermaid measures text in the browser, in the
 * font the site ships) and the code that lays diagrams out
 * (NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION, scripts/diagram-layout-version.mjs).
 * Any change is a miss. Neither the theme nor the page's width changes a
 * layout. Only the layout is kept: the carving drawn from it (keys,
 * channels, arrowheads) runs afresh on every draw, so a change there needs
 * no miss.
 */

const PREFIX = "gitdiagram:layout:";
const INDEX = "gitdiagram:layouts";
/** Layouts kept (most recently used); each is ~10-20 KB. */
const KEEP = 24;

const memory = new Map<string, CarvedLayout>();

/** cyrb53: a fast 53-bit string hash. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function layoutKey(chart: string): string {
  return hash(
    [
      process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "",
      navigator.userAgent,
      chart,
    ].join("\u0000"),
  );
}

function readIndex(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(INDEX) ?? "[]");
    return Array.isArray(value)
      ? value.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

function writeIndex(keys: string[]) {
  try {
    localStorage.setItem(INDEX, JSON.stringify(keys));
  } catch {
    // Kept in memory for this visit regardless.
  }
}

/** The layout kept for `chart` in this browser, if any. */
export function readLayout(chart: string): CarvedLayout | null {
  const key = layoutKey(chart);
  const known = memory.get(key);
  if (known) return known;
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const { layout } = checkLayout(JSON.parse(raw), chart);
    if (!layout) {
      localStorage.removeItem(PREFIX + key);
      return null;
    }
    memory.set(key, layout);
    writeIndex([key, ...readIndex().filter((each) => each !== key)]);
    return layout;
  } catch {
    return null;
  }
}

/** Keeps `chart`'s layout (laid out here, or stored) in this browser. */
export function keepLayout(chart: string, layout: CarvedLayout) {
  const key = layoutKey(chart);
  memory.set(key, layout);
  const keys = [key, ...readIndex().filter((each) => each !== key)];
  try {
    for (const old of keys.splice(KEEP)) localStorage.removeItem(PREFIX + old);
  } catch {
    // Nothing to tidy.
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(layout));
      writeIndex(keys);
      return;
    } catch {
      // Full: make room by dropping the oldest half, once.
      const dropped = keys.splice(Math.max(1, Math.floor(keys.length / 2)));
      try {
        for (const old of dropped) localStorage.removeItem(PREFIX + old);
      } catch {
        return;
      }
    }
  }
}
