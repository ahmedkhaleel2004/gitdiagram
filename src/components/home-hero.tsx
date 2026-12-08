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
import MainCard from "~/components/main-card";
import { SponsorSlot } from "~/components/sponsor-slot";
import { HOME_EXAMPLES, type HomeExamplePath } from "~/features/home/examples";
import {
  frameDiagram,
  frameFew,
  captionGroup,
  hiddenAt,
  shownBox,
  type FrameArea,
} from "~/features/home/frame";
import { HOME_LAYOUTS } from "~/features/home/layouts";
import { carveShowcase } from "~/features/home/showcase";
import { cn } from "~/lib/utils";

import styles from "./home-hero.module.css";

const MemoMainCard = memo(MainCard);
const MemoCarvedDiagram = memo(CarvedDiagram);

/** Where the copy and the diagram stack instead of sitting side by side. */
const STACKED = "(max-width: 1080px)";
const PHONE = "(max-width: 760px)";
const DESK_SCALES = [0.6, 0.55, 0.5, 0.45];
const PHONE_SCALES = [0.52, 0.48];
/** How far apart the rows may be pulled to make room for channel names. */
const STRETCHES = [1, 1.2, 1.4];
/** Score given up per unit of stretch: a little air is fine, a lot of it
 *  costs keys. */
const STRETCH_COST = 30;
/** Score given up per unit of scale: on wide screens shrinking by 0.05 must
 *  buy about three keys; on a phone, where only a few show, about one. */
const SHRINK_COST = 600;
const PHONE_SHRINK_COST = 200;
/** A phone shows its crop in a framed sample: the frame's side margin,
 *  where its keys start (under the caption) and its foot below them. */
const PHONE_FRAME_SIDE = 14;
const PHONE_FRAME_TOP = 44;
const PHONE_FRAME_FOOT = 28;
const PHONE_WINDOW = 340;
/** Hovering across the pills swaps the diagram only where the pointer rests. */
const PREVIEW_DELAY_MS = 90;

interface Measured {
  area: FrameArea;
  stacked: boolean;
  phone: boolean;
}

/** The usable strip of the relief: clear of the words, the caption, the
 *  sponsor line and the slab's rounded corners. Nothing shows outside it. */
function measureArea(
  relief: HTMLElement,
  copy: HTMLElement,
  sponsor: HTMLElement | null,
  stacked: boolean,
  phone: boolean,
): FrameArea {
  const width = relief.clientWidth;
  const height = relief.clientHeight;
  if (phone) {
    // Inside the sample's frame, under its caption; the relief then
    // grows to what shows (PHONE_FRAME_*).
    return {
      left: PHONE_FRAME_SIDE + 14,
      right: width - PHONE_FRAME_SIDE - 14,
      top: PHONE_FRAME_TOP,
      bottom: PHONE_FRAME_TOP + PHONE_WINDOW,
    };
  }
  if (stacked) {
    return { left: 16, right: width - 16, top: 50, bottom: height - 22 };
  }
  const copyRight = copy.offsetLeft + copy.offsetWidth;
  // The caption rides in a group's header row, so the strip runs nearly
  // to the slab's top; the slab's rounded corners keep a margin.
  // Above the sponsor line, which runs the slab's width.
  const floor = sponsor ? sponsor.offsetTop - 8 : height - 40;
  return {
    left: copyRight + 40,
    right: width - 32,
    top: 40,
    bottom: Math.min(height - 40, floor),
  };
}

/** The line to the explainer videos: a lit play mark and a few words.
 *  Phones show it after the sample instead of above the title. */
function VideosPlate({ className }: { className?: string }) {
  return (
    <Link href="/videos" className={cn(styles.plate, className)}>
      <svg className={styles.platePlay} viewBox="0 0 16 16" aria-hidden="true">
        <path d="M5.5 3.8v8.4a.6.6 0 0 0 .9.5l6.6-4.2a.6.6 0 0 0 0-1L6.4 3.3a.6.6 0 0 0-.9.5Z" />
      </svg>
      <span className={styles.plateWide}>
        Watch any repo explained in a minute
      </span>
      <span className={styles.plateNarrow}>
        Watch repos explained in a minute
      </span>
      <span aria-hidden="true" className={styles.plateArrow}>
        →
      </span>
    </Link>
  );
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
  const sponsorRef = useRef<HTMLDivElement>(null);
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
      const phone = matchMedia(PHONE).matches;
      const next = {
        area: measureArea(relief, copy, sponsorRef.current, stacked, phone),
        stacked,
        phone,
      };
      setMeasured((previous) =>
        previous &&
        previous.stacked === next.stacked &&
        previous.phone === next.phone &&
        Math.abs(previous.area.left - next.area.left) < 1 &&
        Math.abs(previous.area.right - next.area.right) < 1 &&
        Math.abs(previous.area.bottom - next.area.bottom) < 1 &&
        Math.abs(previous.area.top - next.area.top) < 1
          ? previous
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(relief);
    observer.observe(copy);
    if (sponsorRef.current) observer.observe(sponsorRef.current);
    return () => observer.disconnect();
  }, []);

  // Carve the example at a few scales (text keeps its size; only the
  // spacing shrinks) and keep the one that frames best in this slab.
  const measure = useTextMeasure();
  const carved = useMemo(() => {
    if (!measure || !measured || !example) return null;
    const scales = measured.phone ? PHONE_SCALES : DESK_SCALES;
    let best = null;
    const focusGroup = HOME_EXAMPLES.find(
      ({ path }) => path === example,
    )?.focus;
    for (const scale of scales) {
      for (const stretch of STRETCHES) {
        // Named, uncrossed channels only (see showcase.ts).
        const geometry = carveShowcase(HOME_LAYOUTS[example], {
          scale,
          stretch,
          measure,
        });
        // A phone shows a few connected keys, centred; wider screens
        // show whole groups.
        const framed = (measured.phone ? frameFew : frameDiagram)(
          geometry,
          measured.area,
          { focusGroup, measure },
        );
        const score =
          framed.score -
          (scales[0]! - scale) *
            (measured.phone ? PHONE_SHRINK_COST : SHRINK_COST) -
          (stretch - 1) * STRETCH_COST;
        if (!best || score > best.score)
          best = { geometry, frame: framed, score };
      }
    }
    return best;
  }, [example, measure, measured]);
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
  const moved = offset.dx !== 0 || offset.dy !== 0;
  const hiddenKey = useMemo(() => {
    if (!geometry || !measured || !frame) return "";
    const ids = moved
      ? hiddenAt(geometry, { tx, ty }, measured.area)
      : frame.hidden;
    return [...ids].sort().join("\n");
  }, [geometry, measured, frame, moved, tx, ty]);
  const hidden = useMemo(
    () => new Set(hiddenKey.split("\n").filter(Boolean)),
    [hiddenKey],
  );
  // Wide screens put the caption in the header row of a group on show (the
  // example's own group, else the widest), beside the group's name; with
  // no group on show, or once panned out of view, it sits above the strip.
  // It takes the widest clear run of that row (no channel crossing it).
  const captionPocket =
    carved && measured && !measured.stacked
      ? captionGroup(
          carved.geometry,
          carved.frame.hidden,
          HOME_EXAMPLES.find(({ path }) => path === example)?.focus,
        )
      : null;
  const captionKey = captionPocket
    ? `${captionPocket.id}:${Math.round(captionPocket.slot.right - captionPocket.slot.left)}`
    : "";
  const inPocket = captionPocket && !hidden.has(captionPocket.id);
  // A narrow group keeps the repository's name and drops the hint.
  const captionRef = useRef<HTMLParagraphElement>(null);
  const [captionShort, setCaptionShort] = useState("");
  useLayoutEffect(() => {
    const caption = captionRef.current;
    if (!caption || !captionKey) return;
    // The hint gives way first (it would cut itself short with an "…").
    const hint = caption.lastElementChild as HTMLElement | null;
    if (hint && hint.scrollWidth > hint.clientWidth + 0.5)
      setCaptionShort(captionKey);
  }, [captionKey]);

  // A phone's few keys are framed as a set: they don't pan.
  const pannable = measured ? !measured.phone : false;
  // On a phone the sample is as tall as what it shows.
  const phoneBox =
    measured?.phone && geometry && frame
      ? shownBox(geometry, frame.hidden)
      : null;
  const reliefStyle = phoneBox
    ? ({
        "--relief-h": `${Math.ceil(phoneBox.h + PHONE_FRAME_TOP + PHONE_FRAME_FOOT)}px`,
      } as CSSProperties)
    : undefined;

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
    if (event.button !== 0 || !frame || !pannable) return;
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
  const caption = (style: CSSProperties | undefined, docked = false) => (
    <p
      ref={docked ? captionRef : undefined}
      className={styles.caption}
      data-docked={docked || undefined}
      data-short={(docked && captionShort === captionKey) || undefined}
      style={style}
    >
      <span className="e6-led" data-on="true" aria-hidden="true" />
      <Link href={example ?? "/"} className={styles.captionRepo}>
        {repoName}
      </Link>
      <span className={styles.captionHint}>
        <span aria-hidden="true">· </span>
        <span className={styles.pointerWord}>
          press a part to open its file
        </span>
        <span className={styles.touchWord}>tap a part to open it</span>
      </span>
    </p>
  );
  // The window the diagram shows through: exactly the usable strip, plus
  // room for the keys' shadows.
  const windowStyle = measured
    ? ({
        "--area-left": `${measured.area.left}px`,
        "--area-right": `${measured.area.right}px`,
        "--area-top": `${measured.area.top}px`,
        "--area-bottom": `${measured.area.bottom}px`,
      } as CSSProperties)
    : undefined;

  return (
    <section
      ref={slabRef}
      className={cn("e6-slab", styles.slab)}
      aria-label="GitDiagram"
    >
      <div ref={copyRef} className={styles.copy}>
        {videosEnabled && <VideosPlate />}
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
        data-pannable={pannable || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <div className={styles.lightpool} aria-hidden="true" />
        {/* Phones: the crop sits in a light frame, a live sample. */}
        <div className={styles.sample} aria-hidden="true" />
        {geometry && frame && (
          <>
            {!inPocket &&
              caption(
                measured && !measured.stacked
                  ? { left: measured.area.left, top: 20 }
                  : undefined,
              )}
            <div className={styles.window} style={windowStyle}>
              <div
                className={styles.planeHost}
                style={{ transform: `translate3d(${tx}px, ${ty}px, 0)` }}
              >
                <MemoCarvedDiagram
                  geometry={geometry}
                  hidden={hidden}
                  lamp={slabRef}
                />
                {inPocket &&
                  caption(
                    {
                      left: captionPocket.slot.right,
                      top:
                        captionPocket.labelBox.y +
                        captionPocket.labelBox.h / 2 +
                        1,
                      maxWidth:
                        captionPocket.slot.right - captionPocket.slot.left,
                    },
                    true,
                  )}
              </div>
            </div>
          </>
        )}
      </div>

      {videosEnabled && <VideosPlate className={styles.plateAfter} />}

      <div ref={sponsorRef} className={styles.sponsor}>
        <SponsorSlot surface="home" variant="line" />
      </div>
    </section>
  );
}
