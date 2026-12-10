import { VIEWER_TEXT } from "~/components/mermaid-diagram-carving";
import type { CarvedLayout } from "./carved-layout";
import { textsToMeasure, type StoredTextWidths } from "./text-widths";

/* A small diagram, its layout and text widths, for first-drawing tests. */

export const chart = [
  "flowchart TD",
  '  web["Web App<br>[src/app/page.tsx]"]',
  '  api["API Server<br>[server/api_main.py]"]',
  '  db[("Database")]',
  "  web -->|calls| api",
  "  api --> db",
].join("\n");

const node = (
  id: string,
  title: string,
  file: string | null,
  x: number,
  y: number,
) => ({
  id,
  title,
  detail: null,
  file,
  href: file ? `https://github.com/acme/demo/blob/main/${file}` : null,
  tone: "toneBlue" as const,
  shape: "rect" as const,
  x,
  y,
  w: 180,
  h: 56,
});

export const layout: CarvedLayout = {
  viewBox: { x: 0, y: 0, w: 600, h: 520 },
  groups: [{ id: "g", label: "Backend", x: 180, y: 160, w: 300, h: 340 }],
  nodes: [
    node("web", "Web App", "src/app/page.tsx", 210, 20),
    node("api", "API Server", "server/api_main.py", 210, 220),
    node("db", "Database", null, 210, 400),
  ],
  edges: [
    { id: "web-api", from: "web", to: "api", d: "M300,76L300,220" },
    { id: "api-db", from: "api", to: "db", d: "M300,276L300,400" },
  ],
  labels: [{ id: "web-api", text: "calls", x: 280, y: 140, w: 40, h: 16 }],
};

/** Widths as a font would give them: 7px a character for names, 6 for mono. */
export function widthsFor(given: CarvedLayout): StoredTextWidths {
  const texts = textsToMeasure(given);
  const per = (kind: string) => (kind === "title" ? 7 : 6) * VIEWER_TEXT;
  return {
    size: VIEWER_TEXT,
    widths: {
      title: texts.title.map((text) => [text, text.length * per("title")]),
      file: texts.file.map((text) => [text, text.length * per("file")]),
      label: texts.label.map((text) => [text, text.length * per("label")]),
      group: texts.group.map((text) => [text, text.length * per("group")]),
    },
  };
}
