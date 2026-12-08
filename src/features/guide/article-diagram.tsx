"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useTextMeasure } from "~/components/e6/carved-diagram";
import { editorial } from "~/components/e6/editorial";
import { carveLayout } from "~/components/e6/carved-geometry";
import {
  CANVAS_PAD,
  CarvedCanvas,
  canvasSize,
  pickCarveScale,
} from "~/components/mermaid-diagram-carved";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

import styles from "./article-diagram.module.css";

/** Taller than this and the drawing is shown smaller (desktop). */
const MAX_HEIGHT = 860;
/** The pocket's inner padding (article-diagram.module.css). */
const PAD = 10;
/** On a phone, below this the names turn to specks: the frame scrolls
 *  sideways instead. */
const MIN_ZOOM = 0.52;
/** Frames narrower than this are a phone's. */
const NARROW = 600;

/**
 * A real stored diagram in an article, drawn the site's own way (raised
 * keys, engraved channels with arrows) from a snapshot of its layout.
 * Pressing a key opens its file on GitHub; the purple key below opens the
 * live diagram. Fitted to the column; on a phone, when fitting would make
 * the names unreadable, it keeps a readable size and scrolls sideways.
 */
export function ArticleDiagram({
  layout,
  repo,
  caption,
}: {
  layout: CarvedLayout;
  /** owner/repo: the live diagram is at /owner/repo. */
  repo: string;
  caption: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const measure = useTextMeasure();
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const update = () => setWidth(frame.clientWidth - PAD * 2);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const view = useMemo(() => {
    if (!measure || width <= 0) return null;
    const scale = pickCarveScale(layout, measure, width, MAX_HEIGHT);
    const geometry = carveLayout(layout, { scale, measure });
    const size = canvasSize(geometry);
    const fit = Math.min(1, width / size.width, MAX_HEIGHT / size.height);
    // A phone keeps the names readable and scrolls; wider screens fit.
    const zoom = width < NARROW ? Math.max(fit, MIN_ZOOM) : fit;
    return { geometry, size, zoom, scrolls: size.width * zoom > width + 1 };
  }, [layout, measure, width]);

  // When it scrolls, open on the flow's start: the topmost part, centred.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || !view?.scrolls) return;
    let top: (typeof view.geometry.tiles)[number] | null = null;
    for (const tile of view.geometry.tiles)
      if (!top || tile.y < top.y) top = tile;
    if (!top) return;
    const centre =
      (top.x + top.w / 2 - view.geometry.bounds.x0 + CANVAS_PAD) * view.zoom;
    frame.scrollLeft = Math.max(0, centre + PAD - frame.clientWidth / 2);
  }, [view]);

  const ratio = layout.viewBox.w / layout.viewBox.h;

  return (
    <figure className={`${styles.figure} ${editorial.breakout}`}>
      <div
        ref={frameRef}
        className={styles.frame}
        data-scrolls={view?.scrolls || undefined}
        tabIndex={view?.scrolls ? 0 : undefined}
        role={view?.scrolls ? "group" : undefined}
        aria-label={
          view?.scrolls
            ? `Architecture diagram of ${repo}, scrolls sideways`
            : undefined
        }
        style={
          view
            ? { height: Math.ceil(view.size.height * view.zoom) + PAD * 2 }
            : ({ "--ratio": ratio } as CSSProperties)
        }
      >
        {view && (
          <div
            className={styles.plane}
            style={{
              width: Math.ceil(view.size.width * view.zoom),
              height: Math.ceil(view.size.height * view.zoom),
            }}
          >
            <div
              style={{
                width: view.size.width,
                transform: `scale(${view.zoom})`,
                transformOrigin: "0 0",
              }}
            >
              <CarvedCanvas geometry={view.geometry} rise={false} />
            </div>
          </div>
        )}
      </div>
      {view?.scrolls && (
        <p className={styles.hint} aria-hidden="true">
          Swipe sideways to see the whole diagram.
        </p>
      )}
      <figcaption className={styles.caption}>
        <span>{caption}</span>
        <Link href={`/${repo}`} className={`e6-key ${styles.key}`}>
          Open the interactive diagram
          <ArrowRight aria-hidden="true" />
        </Link>
      </figcaption>
    </figure>
  );
}
