"use client";

import { lazy, type Ref } from "react";

import type { FirstDrawing } from "~/features/diagram/first-drawing";

import styles from "./diagram-poster.module.css";

/*
 * A stored diagram, drawn into the page's HTML on the server: it shows at
 * first paint, before any of the page's code has run (and without it), and
 * the viewer (mermaid-diagram.tsx) takes its place once it has drawn the
 * same carving in the same place. Two drawings, one shown by the pointer
 * the page will have, as the viewer would show it: on a touch screen the
 * phone's room (the carving for FIRST_DRAWING_ROOMS.phone), with a mouse
 * the frame (for .desk). Where the viewer sizes and places them from the
 * window, the stylesheet does the same sums (diagram-poster.module.css).
 *
 * Drawn on the server only (diagram-poster-drawing.tsx, loaded only
 * there). In the browser this is an empty element React never fills in:
 * it keeps the server's drawing as it is (no second copy of the drawing in
 * the page's data or code, no work to hydrate it) until the page removes
 * it. Every text in it was escaped by React on the server.
 */

const PosterDrawing = lazy(() =>
  import("./diagram-poster-drawing").then((module) => ({
    default: module.PosterDrawing,
  })),
);

export function DiagramPoster({
  drawing,
  ref,
}: {
  drawing: FirstDrawing;
  ref?: Ref<HTMLDivElement>;
}) {
  if (typeof window !== "undefined")
    return (
      <div
        ref={ref}
        className={styles.poster}
        data-diagram-poster=""
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: "" }}
      />
    );
  return (
    <div className={styles.poster} data-diagram-poster="">
      <PosterDrawing drawing={drawing} />
    </div>
  );
}
