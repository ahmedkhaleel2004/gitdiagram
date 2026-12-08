"use client";

import { useMemo, useRef, type CSSProperties } from "react";

import { useTextMeasure } from "~/components/e6/carved-diagram";
import { CarvedCanvas } from "~/components/mermaid-diagram-carved";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import {
  edgeFade,
  frameDiagram,
  useInnerWidth,
} from "~/features/guide/diagram-frame";

import styles from "./diagram-thumb.module.css";

/** The pocket's inner padding (diagram-thumb.module.css). */
const PAD = 5;
const HEIGHT = 168;

/**
 * A stored diagram as a card's picture: drawn by the carved renderer at a
 * readable size, cropped to whole groups and whole keys (nothing sliced
 * at the edge) and centred in the pocket. A picture only: the card around it is the link,
 * so its keys lead nowhere of their own.
 */
export function DiagramThumb({ layout }: { layout: CarvedLayout }) {
  const ref = useRef<HTMLSpanElement>(null);
  const measure = useTextMeasure();
  const width = useInnerWidth(ref, PAD);
  const still = useMemo(
    () => ({
      ...layout,
      nodes: layout.nodes.map((node) => ({ ...node, href: null })),
    }),
    [layout],
  );
  const view = useMemo(
    () =>
      measure && width > 0
        ? frameDiagram(still, measure, width, {
            readable: 0.62,
            cropZoom: 0.62,
            maxHeight: HEIGHT,
            minKeys: 3,
            leads: false,
          })
        : null,
    [still, measure, width],
  );
  const mask = view ? edgeFade(view.cut, 28) : undefined;
  return (
    <span
      ref={ref}
      className={styles.thumb}
      style={{ "--h": `${HEIGHT}px` } as CSSProperties}
      aria-hidden="true"
      inert
    >
      {view && (
        <span
          className={styles.window}
          style={{ maskImage: mask, WebkitMaskImage: mask }}
        >
          <span
            className={styles.plane}
            style={{
              width: view.size.width,
              transform: `translate(${-view.x * view.zoom}px, ${
                (HEIGHT - view.height) / 2 - view.y * view.zoom
              }px) scale(${view.zoom})`,
            }}
          >
            <CarvedCanvas
              geometry={view.geometry}
              rise={false}
              hidden={view.hidden}
            />
          </span>
        </span>
      )}
    </span>
  );
}
