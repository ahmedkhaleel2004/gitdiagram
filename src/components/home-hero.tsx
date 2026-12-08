"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import Link from "next/link";

import { CarvedDiagram, useTextMeasure } from "~/components/e6/carved-diagram";
import { carveLayout } from "~/components/e6/carved-geometry";
import MainCard from "~/components/main-card";
import { NewBadge } from "~/components/new-badge";
import { SponsorSlot } from "~/components/sponsor-slot";
import { HOME_EXAMPLES, type HomeExamplePath } from "~/features/home/examples";
import { frameDiagram, hiddenAt, type FrameArea } from "~/features/home/frame";
import { HOME_LAYOUTS } from "~/features/home/layouts";
import { cn } from "~/lib/utils";

import styles from "./home-hero.module.css";

const MemoMainCard = memo(MainCard);
const MemoCarvedDiagram = memo(CarvedDiagram);

/** Where the copy and the diagram stack instead of sitting side by side. */
const STACKED = "(max-width: 1080px)";
const PHONE = "(max-width: 760px)";
const DESK_SCALES = [0.6, 0.55, 0.5, 0.45];
const PHONE_SCALES = [0.56, 0.5];
/** Score given up per unit of scale: shrinking by 0.05 must buy about three keys. */
const SHRINK_COST = 600;
/** Hovering across the pills swaps the diagram only where the pointer rests. */
const PREVIEW_DELAY_MS = 90;

interface Measured {
  area: FrameArea;
  stacked: boolean;
  phone: boolean;
}

/** The usable strip of the relief: clear of the words, the caption and the
 *  slab's rounded corners. */
function measureArea(
  relief: HTMLElement,
  copy: HTMLElement,
  stacked: boolean,
): FrameArea {
  const width = relief.clientWidth;
  const height = relief.clientHeight;
  if (stacked) {
    return { left: 16, right: width - 16, top: 46, bottom: height - 28 };
  }
  const copyRight = copy.offsetLeft + copy.offsetWidth;
  return {
    left: copyRight + 36,
    right: width - 30,
    top: 72,
    bottom: height - 64,
  };
}

/**
 * The home page's slab: the pitch and the repository form on the left, a
 * real example diagram carved into the rest. Pointing at an example pill
 * carves that example; pressing it opens the diagram.
 */
export function HomeHero({ videosEnabled }: { videosEnabled: boolean }) {
  const slabRef = useRef<HTMLElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const reliefRef = useRef<HTMLDivElement>(null);
  const [example, setExample] = useState<HomeExamplePath | null>(null);
  const [measured, setMeasured] = useState<Measured | null>(null);

  // The first example depends on the screen: Monkeytype's frontend fills a
  // wide slab, FastAPI's request path reads top to bottom on a phone.
  useEffect(() => {
    setExample(
      matchMedia(PHONE).matches
        ? "/fastapi/fastapi"
        : "/monkeytypegame/monkeytype",
    );
  }, []);

  useLayoutEffect(() => {
    const relief = reliefRef.current;
    const copy = copyRef.current;
    if (!relief || !copy) return;
    const update = () => {
      const stacked = matchMedia(STACKED).matches;
      const next = {
        area: measureArea(relief, copy, stacked),
        stacked,
        phone: matchMedia(PHONE).matches,
      };
      setMeasured((previous) =>
        previous &&
        previous.stacked === next.stacked &&
        previous.phone === next.phone &&
        Math.abs(previous.area.left - next.area.left) < 1 &&
        Math.abs(previous.area.right - next.area.right) < 1 &&
        Math.abs(previous.area.bottom - next.area.bottom) < 1
          ? previous
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(relief);
    observer.observe(copy);
    return () => observer.disconnect();
  }, []);

  // Carve the example at a few scales (text keeps its size; only the
  // spacing shrinks) and keep the one that frames best in this slab.
  const measure = useTextMeasure();
  const keepPockets = measured?.stacked ?? false;
  const carved = useMemo(() => {
    if (!measure || !measured || !example) return null;
    const scales = measured.phone ? PHONE_SCALES : DESK_SCALES;
    let best = null;
    for (const scale of scales) {
      const geometry = carveLayout(HOME_LAYOUTS[example], { scale, measure });
      const framed = frameDiagram(geometry, measured.area, {
        keepPockets,
        focusGroup: HOME_EXAMPLES.find(({ path }) => path === example)?.focus,
      });
      const score = framed.score - (scales[0]! - scale) * SHRINK_COST;
      if (!best || score > best.score)
        best = { geometry, frame: framed, score };
    }
    return best;
  }, [example, measure, measured, keepPockets]);
  const geometry = carved?.geometry ?? null;
  const frame = carved?.frame ?? null;

  // Dragging moves the plate; a new frame starts it back where it belongs.
  const [pan, setPan] = useState<{
    of: typeof frame;
    dx: number;
    dy: number;
  } | null>(null);
  const offset = pan && pan.of === frame ? pan : { dx: 0, dy: 0 };
  const tx = (frame?.tx ?? 0) + offset.dx;
  const ty = (frame?.ty ?? 0) + offset.dy;
  // Rebuilt only when its contents change, so dragging re-renders the
  // diagram only as parts go out of view or come back.
  const hiddenKey = useMemo(
    () =>
      geometry && measured
        ? [...hiddenAt(geometry, { tx, ty }, measured.area, { keepPockets })]
            .sort()
            .join("\n")
        : "",
    [geometry, measured, tx, ty, keepPockets],
  );
  const hidden = useMemo(
    () => new Set(hiddenKey.split("\n").filter(Boolean)),
    [hiddenKey],
  );

  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    dx: number;
    dy: number;
    moved: boolean;
    mouse: boolean;
  } | null>(null);
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !frame) return;
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dx: offset.dx,
      dy: offset.dy,
      moved: false,
      mouse: event.pointerType === "mouse",
    };
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.id) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      current.moved = true;
      reliefRef.current?.setPointerCapture(event.pointerId);
      reliefRef.current?.setAttribute("data-dragging", "true");
    }
    setPan({
      of: frame,
      dx: current.dx + dx,
      // Touch pans sideways only, so the page still scrolls.
      dy: current.mouse ? current.dy + dy : current.dy,
    });
  };
  const onPointerEnd = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.id) return;
    drag.current = null;
    if (!current.moved) return;
    reliefRef.current?.removeAttribute("data-dragging");
    // The press that ended a drag is not a click on the key under it.
    reliefRef.current?.addEventListener(
      "click",
      (click) => {
        click.preventDefault();
        click.stopPropagation();
      },
      { capture: true, once: true },
    );
  };

  const previewTimer = useRef(0);
  const onExamplePreview = useCallback((path: string) => {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      setExample(path as HomeExamplePath);
    }, PREVIEW_DELAY_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(previewTimer.current), []);

  const repoName = example?.slice(1) ?? "";
  const reliefStyle = measured
    ? ({ "--area-left": `${measured.area.left}px` } as CSSProperties)
    : undefined;

  return (
    <section
      ref={slabRef}
      className={cn("e6-slab", styles.slab)}
      aria-label="GitDiagram"
    >
      <div ref={copyRef} className={styles.copy}>
        {videosEnabled && (
          <Link href="/videos" className={styles.plate}>
            <NewBadge />
            <span>Watch any repo explained in a minute</span>
            <span aria-hidden="true" className={styles.plateArrow}>
              →
            </span>
          </Link>
        )}
        <h1 className={cn("e6-display", styles.title)}>
          Get a feel for any <em className="e6-accent">codebase.</em>
        </h1>
        <p className={styles.lede}>
          Paste a GitHub repo and get its architecture as an interactive diagram
          in seconds. Press any part to open the real file. Free and open
          source.
        </p>
        <MemoMainCard
          sponsor={false}
          activeExample={example}
          onExamplePreview={onExamplePreview}
        />
      </div>

      <div
        ref={reliefRef}
        className={styles.relief}
        style={reliefStyle}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <div className={styles.lightpool} aria-hidden="true" />
        {geometry && frame && (
          <>
            <p
              className={styles.caption}
              style={
                measured && !measured.stacked
                  ? { left: measured.area.left }
                  : undefined
              }
            >
              <span className="e6-led" data-on="true" aria-hidden="true" />
              <Link href={example ?? "/"} className={styles.captionRepo}>
                {repoName}
              </Link>
              <span className={styles.captionHint}>
                <span aria-hidden="true">· </span>
                <span className={styles.pointerWord}>press</span>
                <span className={styles.touchWord}>tap</span> a part to open its
                file
              </span>
            </p>
            <div
              className={styles.planeHost}
              style={{ transform: `translate3d(${tx}px, ${ty}px, 0)` }}
            >
              <MemoCarvedDiagram
                geometry={geometry}
                hidden={hidden}
                lamp={slabRef}
              />
            </div>
          </>
        )}
      </div>

      <div className={styles.sponsor}>
        <SponsorSlot surface="home" variant="line" />
      </div>
    </section>
  );
}
