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
} from "react";
import Link from "next/link";

import { CarvedDiagram, useTextMeasure } from "~/components/e6/carved-diagram";
import type { CarvedGeometry, Measure } from "~/components/e6/carved-geometry";
import MainCard from "~/components/main-card";
import { SponsorSlot } from "~/components/sponsor-slot";
import { HOME_EXAMPLES, type HomeExamplePath } from "~/features/home/examples";
import {
  frameDiagram,
  frameFew,
  shownBox,
  type FrameArea,
  type ScoredFrame,
} from "~/features/home/frame";
import { HOME_LAYOUTS } from "~/features/home/layouts";
import { carveShowcase, straightenChain } from "~/features/home/showcase";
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
const STRETCHES = [1, 1.2];
/** Score given up per unit of stretch: a little air is fine, a lot of it
 *  costs keys. */
const STRETCH_COST = 30;
/** Score given up per unit of scale: on wide screens shrinking by 0.05 must
 *  buy about three keys; on a phone, where only a few show, about one. */
const SHRINK_COST = 600;
const PHONE_SHRINK_COST = 200;
/** The example shows in a framed window on every screen: a milled frame
 *  with the repository's address in its top row. The keys sit this far in
 *  from its sides and foot, and this far below its top edge. */
const FRAME_PAD = 14;
/** The address bar (--frame-bar in the css) and the air under it. */
const FRAME_HEAD = 44 + 16;
/** Where the frame sits in the relief: on a phone and a tablet it runs
 *  the slab's width under the words (as tall as what it shows, up to the
 *  window); on wide screens it fills the slab beside them. */
const PHONE_FRAME_SIDE = 20;
const PHONE_WINDOW = 340;
const TABLET_FRAME_SIDE = 40;
const TABLET_WINDOW = 620;
/** Below a stacked frame, before the slab's foot. */
const STACKED_FOOT = 12;
const DESK_FRAME_GAP = 36;
const DESK_FRAME_EDGE = 40;
/** Hovering across the pills swaps the diagram only where the pointer rests. */
const PREVIEW_DELAY_MS = 90;

interface Measured {
  /** The window's frame, in the relief's pixels. */
  frame: FrameArea;
  /** Where keys may show: the frame, less its top row and margins. */
  area: FrameArea;
  stacked: boolean;
  phone: boolean;
}

/** The example's frame in the relief: clear of the words and the slab's
 *  rounded corners. A stacked frame's foot is its tallest; it then fits to
 *  what shows. */
function measureFrame(
  relief: HTMLElement,
  copy: HTMLElement,
  sponsor: HTMLElement | null,
  stacked: boolean,
  phone: boolean,
): FrameArea {
  const width = relief.clientWidth;
  const height = relief.clientHeight;
  if (stacked) {
    const side = phone ? PHONE_FRAME_SIDE : TABLET_FRAME_SIDE;
    const tallest = phone ? PHONE_WINDOW : TABLET_WINDOW;
    return {
      left: side,
      right: width - side,
      top: 0,
      bottom: FRAME_HEAD + tallest + FRAME_PAD,
    };
  }
  // Level with the videos pill at the top and the sponsor at the foot,
  // when they are there, so the two columns share their edges.
  const copyRight = copy.offsetLeft + copy.offsetWidth;
  const first = copy.firstElementChild as HTMLElement | null;
  const top =
    first && first.tagName === "A"
      ? copy.offsetTop + first.offsetTop
      : DESK_FRAME_EDGE;
  const foot = sponsor ? sponsor.offsetTop + sponsor.offsetHeight : 0;
  return {
    left: copyRight + DESK_FRAME_GAP,
    right: width - DESK_FRAME_EDGE,
    top,
    bottom: foot > top + 360 ? foot : height - DESK_FRAME_EDGE,
  };
}

/** The sponsor beside the relief, when a campaign is on. */
const sponsorOf = (relief: HTMLElement) =>
  relief.parentElement?.querySelector<HTMLElement>(`.${styles.sponsor}`) ??
  null;

const areaIn = (frame: FrameArea): FrameArea => ({
  left: frame.left + FRAME_PAD,
  right: frame.right - FRAME_PAD,
  top: frame.top + FRAME_HEAD,
  bottom: frame.bottom - FRAME_PAD,
});

interface Carving {
  geometry: CarvedGeometry;
  frame: ScoredFrame;
  score: number;
  /** How far apart its rows were pulled, and what its scale and spacing
   *  cost in the score. */
  stretch: number;
  cost: number;
}

/**
 * An example carved at a few scales and row spacings (text keeps its
 * size; only the spacing changes), keeping the one that frames best in
 * this slab.
 */
function carveBest(
  example: HomeExamplePath,
  measured: Measured,
  measure: Measure,
): Carving | null {
  const scales = measured.phone ? PHONE_SCALES : DESK_SCALES;
  let best: Carving | null = null;
  const focusGroup = HOME_EXAMPLES.find(({ path }) => path === example)?.focus;
  for (const scale of scales) {
    for (const stretch of STRETCHES) {
      // Named, uncrossed channels only (see showcase.ts).
      const geometry = carveShowcase(HOME_LAYOUTS[example], {
        scale,
        stretch,
        measure,
      });
      // A phone shows a few connected keys, centred; wider screens show
      // whole groups.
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
        best = {
          geometry,
          frame: framed,
          score,
          stretch,
          cost: framed.score - score,
        };
    }
  }
  // Carved again with only the channels between the keys on show, so
  // channels running off the crop don't crowd the names of those in it.
  if (best && !measured.phone) {
    const keys = new Set(
      best.geometry.tiles
        .filter((tile) => !best!.frame.hidden.has(tile.id))
        .map((tile) => tile.id),
    );
    const geometry = carveShowcase(HOME_LAYOUTS[example], {
      scale: best.geometry.scale,
      stretch: best.stretch,
      measure,
      keys,
    });
    const frame = frameDiagram(geometry, measured.area, {
      focusGroup,
      measure,
    });
    const score = frame.score - best.cost;
    if (score >= best.score) best = { ...best, geometry, frame, score };
  }
  // A tablet's relief fits to what shows: set it at the top.
  if (best && measured.stacked && !measured.phone) {
    const box = shownBox(best.geometry, best.frame.hidden);
    if (box)
      best = {
        ...best,
        frame: {
          ...best.frame,
          ty: Math.round(measured.area.top - box.y),
        },
      };
  }
  // A phone's chain of keys reads best as one straight, centred column.
  if (best && measured.phone) {
    const column = straightenChain(
      best.geometry,
      best.frame.hidden,
      HOME_LAYOUTS[example],
      measure,
    );
    if (column)
      best = {
        ...best,
        geometry: column,
        frame: frameFew(column, measured.area, { measure }),
      };
  }
  return best;
}

/** Each example carved for a slab once: pointing back at a pill, or at
 *  one carved ahead while the page was idle, shows it at once. */
const CARVINGS = new Map<string, Carving | null>();
const carvingKey = (path: HomeExamplePath, at: Measured) =>
  [
    path,
    at.phone,
    ...[at.area.left, at.area.right, at.area.top, at.area.bottom].map(
      Math.round,
    ),
  ].join("|");
function carvingFor(
  path: HomeExamplePath,
  measured: Measured,
  measure: Measure,
): Carving | null {
  const key = carvingKey(path, measured);
  if (!CARVINGS.has(key)) {
    // A window resized many times keeps only its latest slabs.
    if (CARVINGS.size > 24) CARVINGS.clear();
    CARVINGS.set(key, carveBest(path, measured, measure));
  }
  return CARVINGS.get(key) ?? null;
}

/** The pill to the explainer videos, above the title on every screen: a
 *  small purple play key and a few words. */
function VideosPlate() {
  return (
    <Link href="/videos" className={cn("e6-key-quiet", styles.plate)}>
      <span className={styles.platePlay} aria-hidden="true">
        {/* The triangle's centroid sits a touch right of the key's centre,
            where the eye reads a play mark as centred. */}
        <svg viewBox="0 0 24 24">
          <path d="M9.1 7.4v9.2a1 1 0 0 0 1.5.86l7.4-4.6a1 1 0 0 0 0-1.72l-7.4-4.6a1 1 0 0 0-1.5.86Z" />
        </svg>
      </span>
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
      const frame = measureFrame(
        relief,
        copy,
        sponsorOf(relief),
        stacked,
        phone,
      );
      const next = { frame, area: areaIn(frame), stacked, phone };
      setMeasured((previous) =>
        previous &&
        previous.stacked === next.stacked &&
        previous.phone === next.phone &&
        Math.abs(previous.frame.left - next.frame.left) < 1 &&
        Math.abs(previous.frame.right - next.frame.right) < 1 &&
        Math.abs(previous.frame.bottom - next.frame.bottom) < 1 &&
        Math.abs(previous.frame.top - next.frame.top) < 1
          ? previous
          : next,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(relief);
    observer.observe(copy);
    const sponsor = sponsorOf(relief);
    if (sponsor) observer.observe(sponsor);
    return () => observer.disconnect();
  }, []);

  // Carve the example at a few scales (text keeps its size; only the
  // spacing shrinks) and keep the one that frames best in this slab.
  const measure = useTextMeasure();
  const carved = useMemo(
    () =>
      measure && measured && example
        ? carvingFor(example, measured, measure)
        : null,
    [example, measure, measured],
  );
  // The other examples, carved while the page is idle.
  useEffect(() => {
    if (!measure || !measured || !carved) return;
    const idle =
      window.requestIdleCallback ??
      ((run: () => void) => window.setTimeout(run, 200));
    const cancel =
      window.cancelIdleCallback ??
      ((handle: number) => window.clearTimeout(handle));
    const handles: number[] = [];
    for (const { path } of HOME_EXAMPLES) {
      if (CARVINGS.has(carvingKey(path, measured))) continue;
      handles.push(
        idle(() => {
          carvingFor(path, measured, measure);
        }),
      );
    }
    return () => handles.forEach((handle) => cancel(handle));
  }, [carved, measure, measured]);
  const geometry = carved?.geometry ?? null;
  const frame = carved?.frame ?? null;
  const hidden = frame?.hidden;

  // A stacked frame is as tall as what it shows.
  const stackedBox =
    measured?.stacked && geometry && frame
      ? shownBox(geometry, frame.hidden)
      : null;
  const frameBox = measured
    ? {
        ...measured.frame,
        bottom: stackedBox
          ? Math.ceil(measured.area.top + stackedBox.h + FRAME_PAD)
          : measured.frame.bottom,
      }
    : null;
  const reliefStyle = frameBox
    ? ({
        "--frame-left": `${frameBox.left}px`,
        "--frame-top": `${frameBox.top}px`,
        "--frame-w": `${frameBox.right - frameBox.left}px`,
        "--frame-h": `${frameBox.bottom - frameBox.top}px`,
        ...(measured?.stacked && stackedBox
          ? { "--relief-h": `${frameBox.bottom + STACKED_FOOT}px` }
          : {}),
      } as CSSProperties)
    : undefined;

  // A narrow frame keeps the repository's address and drops the hint.
  const captionRef = useRef<HTMLParagraphElement>(null);
  const captionKey = frameBox
    ? `${example}:${Math.round(frameBox.right - frameBox.left)}`
    : "";
  const [captionShort, setCaptionShort] = useState("");
  useLayoutEffect(() => {
    const caption = captionRef.current;
    if (!caption || !captionKey) return;
    // The hint gives way first (it would cut itself short with an "…"),
    // measured again once the mono face has loaded.
    const check = () => {
      const hint = caption.lastElementChild as HTMLElement | null;
      if (hint && hint.scrollWidth > hint.clientWidth + 0.5)
        setCaptionShort(captionKey);
    };
    check();
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) check();
    });
    return () => {
      live = false;
    };
    // Again once the caption is on show (it waits for the first carving).
  }, [captionKey, geometry]);

  const previewTimer = useRef(0);
  const onExamplePreview = useCallback((path: string) => {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      setExample(path as HomeExamplePath);
    }, PREVIEW_DELAY_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(previewTimer.current), []);

  const repoName = example?.slice(1) ?? "";
  return (
    <section
      ref={slabRef}
      className={cn("e6-slab", styles.slab)}
      aria-label="GitDiagram"
    >
      <div ref={copyRef} className={styles.copy}>
        {videosEnabled && <VideosPlate />}
        <h1 className={cn("e6-display", styles.title)}>
          Repository to <em className="e6-accent">diagram.</em>
        </h1>
        <p className={styles.lede}>
          {videosEnabled
            ? "Turn any GitHub repository into an interactive diagram or explainer video."
            : "Turn any GitHub repository into an interactive diagram."}
        </p>
        <MemoMainCard
          sponsor={false}
          label={false}
          activeExample={example}
          onExamplePreview={onExamplePreview}
        />
      </div>

      {/* Under the words on desktop, between the examples and the diagram
          on narrow screens. */}
      <SponsorSlot surface="home" className={styles.sponsor} />

      <div ref={reliefRef} className={styles.relief} style={reliefStyle}>
        <div className={styles.lightpool} aria-hidden="true" />
        {/* The example in a milled frame, its address in the top row:
            what a repository's page shows. */}
        <div className={styles.sample} aria-hidden="true" />
        {geometry && frame && hidden && (
          <>
            <p
              ref={captionRef}
              key={example}
              className={styles.caption}
              data-short={captionShort === captionKey || undefined}
            >
              <span className="e6-led" data-on="true" aria-hidden="true" />
              <Link href={example ?? "/"} className={styles.captionRepo}>
                <span className={styles.captionHost}>gitdiagram.com/</span>
                {repoName}
              </Link>
              <span className={styles.captionHint}>
                <span className={styles.pointerWord}>
                  Press a part to open its file
                </span>
                <span className={styles.touchWord}>Tap a part to open it</span>
              </span>
            </p>
            <div className={styles.window}>
              <div
                key={example}
                className={styles.planeHost}
                style={{
                  transform: `translate3d(${frame.tx}px, ${frame.ty}px, 0)`,
                }}
              >
                <MemoCarvedDiagram
                  geometry={geometry}
                  hidden={hidden}
                  lamp={slabRef}
                />
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
