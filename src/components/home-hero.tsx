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
  type RefObject,
} from "react";
import { IntentLink } from "~/components/intent-link";

import { CarvedDiagram, useTextMeasure } from "~/components/e6/carved-diagram";
import { useDiagramMedia } from "~/hooks/use-diagram-media";
import MainCard from "~/components/main-card";
import { SponsorSlot } from "~/components/sponsor-slot";
import { HOME_EXAMPLES, type HomeExamplePath } from "~/features/home/examples";
import {
  carvingNow,
  readyCarving,
  startCarver,
  type Carved,
  type Carver,
} from "~/features/home/carvings";
import { shownBox, type FrameArea } from "~/features/home/frame";
import { cn } from "~/lib/utils";

import styles from "./home-hero.module.css";
import { warmDiagramRenderer } from "~/components/generation/warm-diagram-renderer";

const MemoMainCard = memo(MainCard);
const MemoCarvedDiagram = memo(CarvedDiagram);

/** Where the copy and the diagram stack instead of sitting side by side. */
const STACKED = "(max-width: 1080px)";
const PHONE = "(max-width: 760px)";
/** On a tablet the example shows in a window under the words, running
 *  the slab's width (as tall as what it shows, up to TABLET_WINDOW): its
 *  keys sit this far inside it. Phones show no diagram. */
const FRAME_PAD = 14;
const TABLET_FRAME_SIDE = 40;
const TABLET_WINDOW = 620;
/** Below a stacked frame, before the slab's foot. */
const STACKED_FOOT = 12;
/** The diagram's top on wide screens without the videos pill to line up
 *  with. */
const DESK_FRAME_TOP = 40;
/** Hovering across the pills swaps the diagram only where the pointer rests. */
const PREVIEW_DELAY_MS = 90;
/** Left alone, the slab moves on to the next example this often. */
const ADVANCE_MS = 5_000;
/** How long the outgoing example takes to fade before the next rises
 *  (the .window[data-leaving] transition in the css). */
const LEAVE_MS = 260;

/** On wide screens the diagram starts this far from the words and stays
 *  this far in from the slab's right and bottom edges: whole keys and
 *  whole groups only, nothing cut by an edge. */
const DESK_GAP = 64;
const DESK_EDGE = 56;

interface Measured {
  /** The diagram's frame, in the relief's pixels. */
  frame: FrameArea;
  /** Where whole keys are framed: the frame, less its margins. */
  area: FrameArea;
  stacked: boolean;
  /** The relief's size, for what bleeds past the frame. */
  width: number;
  height: number;
}

/** The diagram's frame in the relief, clear of the words. Stacked, its
 *  foot is its tallest; it then fits to what shows. On wide screens it is
 *  the slab beside the words. */
function measureFrame(
  relief: HTMLElement,
  copy: HTMLElement,
  stacked: boolean,
): FrameArea {
  const width = relief.clientWidth;
  const height = relief.clientHeight;
  if (stacked) {
    return {
      left: TABLET_FRAME_SIDE,
      right: width - TABLET_FRAME_SIDE,
      top: 0,
      bottom: FRAME_PAD + TABLET_WINDOW + FRAME_PAD,
    };
  }
  // Level with the videos pill at the top, when it is there, so the two
  // columns share their top edge.
  const copyRight = copy.offsetLeft + copy.offsetWidth;
  const first = copy.firstElementChild as HTMLElement | null;
  const top =
    first && first.tagName === "A"
      ? copy.offsetTop + first.offsetTop
      : DESK_FRAME_TOP;
  return {
    left: copyRight + DESK_GAP,
    right: width,
    top,
    bottom: height,
  };
}

/** Where whole keys are framed. */
function areaIn(frame: FrameArea, stacked: boolean): FrameArea {
  if (!stacked)
    return {
      left: frame.left,
      right: frame.right - DESK_EDGE,
      top: frame.top,
      bottom: frame.bottom - DESK_EDGE,
    };
  return {
    left: frame.left + FRAME_PAD,
    right: frame.right - FRAME_PAD,
    top: frame.top + FRAME_PAD,
    bottom: frame.bottom - FRAME_PAD,
  };
}

/** How quickly the lamp's pool catches up with the mouse: about two
 *  thirds of the way in this long, like a lamp with some weight to it. */
const POOL_EASE_MS = 120;

/**
 * The lamp's pool of light over the slab. It rests up to the right and
 * follows a mouse, eased; when the mouse leaves the window it drifts
 * back. Only its transform moves (no repaint of the slab, no restyling
 * of the page), and on touch screens and with reduced motion it rests.
 */
function useLampPool(poolRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (
      !matchMedia("(hover: hover) and (pointer: fine)").matches ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    // The pointer, in the window's pixels; null when it is away.
    let pointer: { x: number; y: number } | null = null;
    // The pool's offset from its resting place, eased toward its target.
    const offset = { x: 0, y: 0 };
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      const step = 1 - Math.exp(-Math.min(now - last || 16, 64) / POOL_EASE_MS);
      last = now;
      const pool = poolRef.current;
      const host = pool?.offsetParent;
      let target = { x: 0, y: 0 };
      if (pool && pointer && host) {
        const box = host.getBoundingClientRect();
        // Its resting centre, from its left and top in the css.
        target = {
          x: pointer.x - (box.left + pool.offsetLeft),
          y: pointer.y - (box.top + pool.offsetTop),
        };
      }
      offset.x += (target.x - offset.x) * step;
      offset.y += (target.y - offset.y) * step;
      const moving =
        Math.abs(target.x - offset.x) + Math.abs(target.y - offset.y) > 0.5;
      if (!moving) Object.assign(offset, target);
      pool?.style.setProperty(
        "transform",
        `translate(calc(-50% + ${offset.x.toFixed(1)}px), calc(-50% + ${offset.y.toFixed(1)}px))`,
      );
      raf = moving ? requestAnimationFrame(tick) : 0;
    };
    const wake = () => {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      pointer = { x: event.clientX, y: event.clientY };
      wake();
    };
    const onLeave = (event: PointerEvent) => {
      if (event.relatedTarget) return;
      pointer = null;
      wake();
    };
    const root = document.documentElement;
    window.addEventListener("pointermove", onMove, { passive: true });
    root.addEventListener("pointerout", onLeave);
    window.addEventListener("scroll", wake, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerout", onLeave);
      window.removeEventListener("scroll", wake);
      cancelAnimationFrame(raf);
    };
    // The pool is a ref, read on each frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** The pill to the explainer videos, above the title on every screen: a
 *  small purple play key and a few words. */
function VideosPlate() {
  return (
    <IntentLink href="/videos" className={cn("e6-key-quiet", styles.plate)}>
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
    </IntentLink>
  );
}

/**
 * The home page's slab: the pitch and the repository form on the left, a
 * real example diagram carved into the rest. Pointing at an example pill
 * carves that example; pressing it opens the diagram.
 */
export function HomeHero({ videosEnabled }: { videosEnabled: boolean }) {
  const slabRef = useRef<HTMLElement>(null);
  // The lamp's box (the slab's, with nothing in it to restyle) and its
  // pool of light on the slab.
  const lampRef = useRef<HTMLDivElement>(null);
  const poolRef = useRef<HTMLDivElement>(null);
  useLampPool(poolRef);
  const copyRef = useRef<HTMLDivElement>(null);
  const reliefRef = useRef<HTMLDivElement>(null);
  // FastAPI first: the cleanest of the four. Its pill is lit in the
  // server's HTML already (phones never light one: main-card.module.css),
  // so the first paint is final but for the diagram itself.
  const [example, setExample] = useState<HomeExamplePath>("/fastapi/fastapi");
  const [measured, setMeasured] = useState<Measured | null>(null);
  // The form and the examples open diagrams: have their code ready by then.
  useEffect(() => warmDiagramRenderer(), []);

  // Phones show no diagram: the words, the form and the sponsor are the
  // whole slab there, and no pill is marked as on show.
  const phone = useDiagramMedia(PHONE);
  const reduceMotion = useDiagramMedia("(prefers-reduced-motion: reduce)");

  useLayoutEffect(() => {
    const relief = reliefRef.current;
    const copy = copyRef.current;
    if (!relief || !copy) return;
    if (phone) {
      setMeasured(null);
      return;
    }
    const update = () => {
      const stacked = matchMedia(STACKED).matches;
      const frame = measureFrame(relief, copy, stacked);
      const next = {
        frame,
        area: areaIn(frame, stacked),
        stacked,
        // Only wide screens reach past the frame (a stacked relief's
        // height follows what it shows).
        width: relief.clientWidth,
        height: stacked ? 0 : relief.clientHeight,
      };
      setMeasured((previous) =>
        previous &&
        previous.width === next.width &&
        previous.height === next.height &&
        previous.stacked === next.stacked &&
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
    return () => observer.disconnect();
  }, [phone]);

  // The example carved for this slab (carvings.ts), made off the page's
  // thread. Until it is there, what was on show stays: the example before
  // it, or the same one carved a moment ago while the window is resized.
  const measure = useTextMeasure();
  const [onShow, setOnShow] = useState<Carved | null>(null);
  const carved = useMemo(() => {
    if (!measure || !measured) return null;
    const ready = readyCarving(example, measured);
    if (ready) return ready;
    // Beside the words and under them are drawn differently: nothing from
    // the one stands in for the other.
    if (onShow && onShow.stacked !== measured.stacked)
      return carvingNow(example, measured, measure) ?? onShow;
    return onShow;
  }, [example, measure, measured, onShow]);
  if (carved && carved !== onShow) setOnShow(carved);

  const windowRef = useRef<HTMLDivElement>(null);
  const exampleRef = useRef(example);
  useLayoutEffect(() => {
    exampleRef.current = example;
  });
  // Before the browser paints, so the first example is not a frame later.
  const carverRef = useRef<Carver | null>(null);
  useLayoutEffect(() => {
    // Asked of the window too: the first render doesn't know it yet.
    if (phone || matchMedia(PHONE).matches) return;
    const carver = startCarver((made) => {
      if (made.stacked !== matchMedia(STACKED).matches) return;
      if (made.path !== exampleRef.current) {
        if (windowRef.current) return;
        // Nothing is on show, so the one looked at could not be carved:
        // this one, rather than an empty slab.
        setExample(made.path);
      }
      setOnShow(made);
    });
    carverRef.current = carver;
    return () => {
      carverRef.current = null;
      carver.stop();
    };
  }, [phone]);
  // The one looked at first, then the others, ahead of a visitor's asking.
  useLayoutEffect(() => {
    if (!measure || !measured) return;
    const others = HOME_EXAMPLES.map(({ path }) => path).filter(
      (path) => path !== example,
    );
    carverRef.current?.want([example, ...others], measured, measure);
  }, [example, measure, measured, phone]);
  const geometry = carved?.carving.geometry ?? null;
  const frame = carved?.carving.frame ?? null;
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

  // The pill marked as on show runs ahead of the diagram while the slab
  // moves on by itself: it lights first, then the diagram follows it.
  const [picked, setPicked] = useState<HomeExamplePath | null>(null);
  // How the example on show arrived: a hover swaps it quickly, the slab
  // moving on by itself fades it in slowly. The first one can't be in the
  // server's HTML (it is carved for this window, in its fonts), so it fades
  // in where it stands: nothing on a page that is loading may move.
  const [arrival, setArrival] = useState<"first" | "hover" | "auto">("first");
  // It counts once that example shows: changed under the one still on show,
  // it would play that one's arrival again.
  const [shownArrival, setShownArrival] = useState(arrival);
  if (carved?.path === example && shownArrival !== arrival)
    setShownArrival(arrival);
  const landTimer = useRef(0);
  // An example landed: the window shows again (the new plane fades itself
  // in from the same frame, so the two never blink).
  useLayoutEffect(() => {
    delete windowRef.current?.dataset.leaving;
  }, [carved?.path]);

  const previewTimer = useRef(0);
  const onExamplePreview = useCallback((path: string) => {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      // A hover wins over a switch the slab had under way.
      window.clearTimeout(landTimer.current);
      delete windowRef.current?.dataset.leaving;
      setPicked(null);
      setArrival("hover");
      setExample(path as HomeExamplePath);
    }, PREVIEW_DELAY_MS);
  }, []);
  useEffect(
    () => () => {
      window.clearTimeout(previewTimer.current);
      window.clearTimeout(landTimer.current);
    },
    [],
  );

  // Left alone, the slab moves on to the next example every ADVANCE_MS: the
  // one on show fades out, the next rises in. It waits while the pointer
  // is on the diagram or the examples (or they have focus), and starts its
  // count again when it leaves; nothing while the tab is hidden or the
  // slab is scrolled away, and never with reduced motion.
  const live = measured !== null && !reduceMotion;
  useEffect(() => {
    const slab = slabRef.current;
    const relief = reliefRef.current;
    if (!live || !slab || !relief) return;
    let timer = 0;
    let pointing = false;
    let focused = false;
    let onScreen = true;
    // A new example can land under a pointer that hasn't moved since: ask
    // the page what it rests on, not only the last move.
    const hovering = () =>
      matchMedia("(hover: hover)").matches &&
      (relief.querySelector("a:hover") !== null ||
        slab.querySelector('[role="group"][aria-label="Examples"]:hover') !==
          null);
    const advance = () => {
      if (hovering()) {
        schedule();
        return;
      }
      const from = HOME_EXAMPLES.findIndex(
        ({ path }) => path === exampleRef.current,
      );
      const next = HOME_EXAMPLES[(from + 1) % HOME_EXAMPLES.length]!.path;
      setPicked(next);
      const win = windowRef.current;
      if (win) win.dataset.leaving = "true";
      window.clearTimeout(landTimer.current);
      landTimer.current = window.setTimeout(
        () => {
          setArrival("auto");
          setPicked(null);
          setExample(next);
        },
        win ? LEAVE_MS : 0,
      );
      schedule();
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (pointing || focused || !onScreen || document.hidden) return;
      timer = window.setTimeout(advance, ADVANCE_MS);
    };
    const examples = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest('[role="group"][aria-label="Examples"]') !== null;
    // On the diagram: on one of its parts (about to open it), or on the
    // example pills. Resting anywhere else, the slab keeps moving on.
    const onDiagram = (event: PointerEvent) =>
      examples(event.target) ||
      (event.target instanceof Element &&
        relief.contains(event.target) &&
        event.target.closest("a") !== null);
    const setPointing = (next: boolean) => {
      if (next === pointing) return;
      pointing = next;
      schedule();
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "touch") setPointing(onDiagram(event));
    };
    const onLeave = () => setPointing(false);
    const onFocus = (event: FocusEvent) => {
      const next =
        examples(event.target) ||
        (event.target instanceof Node && relief.contains(event.target));
      if (next === focused) return;
      focused = next;
      schedule();
    };
    const onBlur = (event: FocusEvent) => {
      if (event.relatedTarget && slab.contains(event.relatedTarget as Node))
        return;
      focused = false;
      schedule();
    };
    const seen = new IntersectionObserver(
      ([entry]) => {
        onScreen = entry?.isIntersecting ?? true;
        schedule();
      },
      { threshold: 0.3 },
    );
    seen.observe(relief);
    slab.addEventListener("pointermove", onMove, { passive: true });
    slab.addEventListener("pointerleave", onLeave);
    slab.addEventListener("focusin", onFocus);
    slab.addEventListener("focusout", onBlur);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(landTimer.current);
      // The window of the moment, whatever example it shows.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      delete windowRef.current?.dataset.leaving;
      seen.disconnect();
      slab.removeEventListener("pointermove", onMove);
      slab.removeEventListener("pointerleave", onLeave);
      slab.removeEventListener("focusin", onFocus);
      slab.removeEventListener("focusout", onBlur);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [live]);

  const plane = carved && geometry && frame && hidden && (
    <div ref={windowRef} className={styles.window} data-arrival={shownArrival}>
      <div className={styles.plane}>
        <div
          key={carved.path}
          className={styles.planeHost}
          style={{
            transform: `translate3d(${frame.tx}px, ${frame.ty}px, 0)`,
          }}
        >
          <MemoCarvedDiagram
            geometry={geometry}
            hidden={hidden}
            lamp={lampRef}
            reading
          />
        </div>
      </div>
    </div>
  );
  return (
    <>
      <section
        ref={slabRef}
        className={cn("e6-slab", styles.slab)}
        aria-label="GitDiagram"
      >
        <div ref={lampRef} className={styles.lampBox} aria-hidden="true" />
        <div ref={poolRef} className={styles.pool} aria-hidden="true" />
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
            activeExample={phone ? null : (picked ?? example)}
            onExamplePreview={phone ? undefined : onExamplePreview}
          />
          <SponsorSlot surface="home" className={styles.sponsor} />
        </div>

        <div ref={reliefRef} className={styles.relief} style={reliefStyle}>
          {plane}
        </div>
      </section>
    </>
  );
}
