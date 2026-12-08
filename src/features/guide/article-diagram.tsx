"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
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
const MIN_ZOOM = 0.72;
/** Frames narrower than this are a phone's. */
const NARROW = 600;
/** Wider screens fit the whole drawing, down to this; past it they scroll. */
const WIDE_MIN_ZOOM = 0.5;

/**
 * A real stored diagram in an article, drawn the site's own way (raised
 * keys, engraved channels with arrows) from a snapshot of its layout.
 * Pressing a key opens its file on GitHub; the purple key below opens the
 * live diagram. Fitted to the column; when fitting would make the names
 * unreadable, it keeps a readable size and scrolls (or drags) sideways.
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
    // Fit the whole drawing while the names stay readable; past that it
    // keeps a readable size and scrolls sideways.
    const zoom = Math.max(fit, width < NARROW ? MIN_ZOOM : WIDE_MIN_ZOOM);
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

  // With a mouse, drag the drawing sideways; a drag never opens a part.
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!view?.scrolls || event.pointerType !== "mouse" || event.button !== 0)
      return;
    drag.current = {
      x: event.clientX,
      left: event.currentTarget.scrollLeft,
      moved: false,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) return;
    const dx = event.clientX - state.x;
    if (!state.moved && Math.abs(dx) < 4) return;
    if (!state.moved) event.currentTarget.setPointerCapture(event.pointerId);
    state.moved = true;
    event.currentTarget.scrollLeft = state.left - dx;
  };
  const endDrag = () => {
    const state = drag.current;
    // Let the click that ends a drag see it, then forget it.
    if (state?.moved) window.setTimeout(() => (drag.current = null));
    else drag.current = null;
  };
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (drag.current?.moved) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const ratio = layout.viewBox.w / layout.viewBox.h;

  return (
    <figure className={`${styles.figure} ${editorial.breakout}`}>
      <div
        ref={frameRef}
        className={styles.frame}
        data-scrolls={view?.scrolls || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClickCapture={onClickCapture}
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
          <span className={styles.touch}>Swipe</span>
          <span className={styles.mouse}>Drag or scroll</span> sideways to see
          the whole diagram.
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
