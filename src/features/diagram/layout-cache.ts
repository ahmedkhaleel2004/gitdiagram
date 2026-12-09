import type { CarvedLayout } from "~/features/diagram/carved-layout";

/*
 * The diagram viewer's layouts, kept in this browser: Mermaid and ELK
 * measure the parts' text in the device's own fonts and lay them out,
 * seconds of work on a phone, and give the same layout every time on the
 * same device. A diagram seen before (a reload, Back, a returning visitor)
 * draws from here instead, the very layout this browser worked out.
 *
 * A layout is kept for exactly what it came from: the diagram's text, the
 * theme, the width it was laid out at, this browser (its user agent), how
 * its fonts measure, and the code that lays diagrams out
 * (NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION, a hash of that code and of Mermaid's,
 * ELK's and DOMPurify's versions, set in next.config.js). Any change is a
 * miss. Only the layout is kept: the carving drawn from it (keys, channels,
 * arrowheads) runs afresh on every draw, so a change there needs no miss.
 */

const PREFIX = "gitdiagram:layout:";
const INDEX = "gitdiagram:layouts";
/** Layouts kept (most recently used); each is ~10-20 KB. */
const KEEP = 24;

const memory = new Map<string, CarvedLayout>();

export interface LayoutSource {
  chart: string;
  dark: boolean;
  width: number;
}

/** How Mermaid's default font stack measures in this browser right now. */
function fontProbe(): string {
  try {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return "";
    return [16, 12]
      .map((size) => {
        context.font = `${size}px "trebuchet ms", verdana, arial, sans-serif`;
        return context
          .measureText("Mermaid lays out api/routes_v2.py → Worker Queue")
          .width.toFixed(4);
      })
      .join(",");
  } catch {
    return "";
  }
}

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

export function layoutKey({ chart, dark, width }: LayoutSource): string {
  return hash(
    [
      process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "",
      dark ? "dark" : "light",
      String(width),
      navigator.userAgent,
      fontProbe(),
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

function isLayout(value: unknown): value is CarvedLayout {
  if (typeof value !== "object" || value === null) return false;
  const layout = value as Partial<CarvedLayout>;
  return (
    typeof layout.viewBox === "object" &&
    Array.isArray(layout.nodes) &&
    layout.nodes.length > 0 &&
    Array.isArray(layout.groups) &&
    Array.isArray(layout.edges) &&
    Array.isArray(layout.labels)
  );
}

/** The layout this browser worked out before for `source`, if kept. */
export function readLayout(source: LayoutSource): CarvedLayout | null {
  const key = layoutKey(source);
  const known = memory.get(key);
  if (known) return known;
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const layout: unknown = JSON.parse(raw);
    if (!isLayout(layout)) {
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

/** Keeps the layout Mermaid and ELK just worked out for `source`. */
export function keepLayout(source: LayoutSource, layout: CarvedLayout) {
  const key = layoutKey(source);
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
