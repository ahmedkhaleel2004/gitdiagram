"use client";

import { ArrowRight, Expand } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, type CSSProperties, type ReactNode } from "react";

import { useTextMeasure } from "~/components/e6/carved-diagram";
import { editorial } from "~/components/e6/editorial";
import { CarvedCanvas } from "~/components/mermaid-diagram-carved";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

import styles from "./article-diagram.module.css";
import { edgeFade, frameDiagram, useInnerWidth } from "./diagram-frame";

/** The pocket's inner padding (article-diagram.module.css). */
const PAD = 10;
/** Frames narrower than this are a phone's. */
const NARROW = 600;
/** Whole when it reads at this size or larger; otherwise a readable crop. */
const WIDE = {
  readable: 0.7,
  cropZoom: 0.86,
  maxHeight: 880,
  cropHeight: 640,
};
const PHONE = { readable: 0.68, cropZoom: 0.72, maxHeight: 480 };

/**
 * A real stored diagram in an article, drawn the site's own way (raised
 * keys, engraved channels with arrows) from a snapshot of its layout. It
 * sits still: whole and centred when the names stay readable, otherwise a
 * readable window on the flow's start, faded where it is cut, with the
 * live diagram (the whole of it, to pan and zoom) one key away. Pressing
 * a key opens its file on GitHub.
 */
export function ArticleDiagram({
  layout,
  repo,
  caption,
  quietKey = false,
}: {
  layout: CarvedLayout;
  /** owner/repo: the live diagram is at /owner/repo. */
  repo: string;
  /** A quiet key, when a purple one to the same diagram is just above. */
  quietKey?: boolean;
  /** What the diagram is; the line on opening a part follows it. */
  caption: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const measure = useTextMeasure();
  const width = useInnerWidth(frameRef, PAD);

  const view = useMemo(() => {
    if (!measure || width <= 0) return null;
    return frameDiagram(layout, measure, width, width < NARROW ? PHONE : WIDE);
  }, [layout, measure, width]);

  const mask = view ? edgeFade(view.cut, width < NARROW ? 56 : 40) : undefined;

  return (
    <figure className={`${styles.figure} ${editorial.breakout}`}>
      <div
        ref={frameRef}
        className={styles.frame}
        data-cropped={view?.cropped || undefined}
        style={
          view
            ? { height: view.height + PAD * 2 }
            : ({
                "--ratio": layout.viewBox.w / layout.viewBox.h,
              } as CSSProperties)
        }
      >
        {view && (
          <div
            className={styles.window}
            style={{
              height: view.height,
              maskImage: mask,
              WebkitMaskImage: mask,
            }}
          >
            <div
              className={styles.plane}
              style={{
                width: view.size.width,
                transform: `translate(${-view.x * view.zoom}px, ${
                  -view.y * view.zoom
                }px) scale(${view.zoom})`,
              }}
            >
              <CarvedCanvas geometry={view.geometry} rise={false} />
            </div>
          </div>
        )}
      </div>
      {view?.cropped && (
        <p className={styles.extent}>
          Showing {view.shown} of {view.geometry.tiles.length} parts
        </p>
      )}
      <figcaption className={styles.caption}>
        <span>
          {caption} <span className={styles.touch}>Tap</span>
          <span className={styles.mouse}>Click</span> a part to open its file on
          GitHub.
        </span>
        <Link
          href={`/${repo}`}
          className={`${quietKey ? "e6-key-quiet" : "e6-key"} ${styles.key}`}
        >
          <Expand aria-hidden="true" className={styles.touch} />
          Explore the diagram
          <ArrowRight aria-hidden="true" className={styles.mouse} />
        </Link>
      </figcaption>
    </figure>
  );
}
