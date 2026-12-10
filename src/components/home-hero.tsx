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
import Link from "next/link";

import { CarvedDiagram, useTextMeasure } from "~/components/e6/carved-diagram";
import type { CarvedGeometry, Measure } from "~/components/e6/carved-geometry";
import { useDiagramMedia } from "~/hooks/use-diagram-media";
import MainCard from "~/components/main-card";
import { SponsorSlot } from "~/components/sponsor-slot";
import { HOME_EXAMPLES, type HomeExamplePath } from "~/features/home/examples";
import {
  frameDiagram,
  hiddenAt,
  hideLoose,
  shownBox,
  type FrameArea,
  type ScoredFrame,
} from "~/features/home/frame";
import { HOME_LAYOUTS } from "~/features/home/layouts";
import { carveShowcase } from "~/features/home/showcase";
import { cn } from "~/lib/utils";

import styles from "./home-hero.module.css";
import { warmDiagramRenderer } from "~/components/generation/warm-diagram-renderer";

const MemoMainCard = memo(MainCard);
const MemoCarvedDiagram = memo(CarvedDiagram);

/** Where the copy and the diagram stack instead of sitting side by side. */
const STACKED = "(max-width: 1080px)";
const PHONE = "(max-width: 760px)";
const DESK_SCALES = [0.6, 0.55, 0.5, 0.45];
/** How far apart the rows may be pulled to make room for channel names. */
const STRETCHES = [1, 1.2];
/** Score given up per unit of stretch: a little air is fine, a lot of it
 *  costs keys. */
const STRETCH_COST = 30;
/** Score given up per unit of scale: shrinking by 0.05 must buy about
 *  three keys. */
const SHRINK_COST = 600;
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

/** On wide screens the diagram starts this far from the words and runs
 *  off the slab's right and bottom edges. Whole groups are framed this far
 *  in from those edges; the rest bleeds. */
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

/**
 * On wide screens the slab shows, beyond its framed groups, whatever lies
 * past its right and bottom edges (cut by the slab), never anything under
 * the words. The chosen group sits at the top left of the strip, so the
 * rest of the diagram runs on past the edges.
 */
function bleed(
  carving: Carving,
  measured: Measured,
  example: HomeExamplePath,
): Carving {
  const area = measured.area;
  const { geometry } = carving;
  // What the slab shows.
  const seen = {
    left: area.left,
    top: area.top,
    right: measured.width,
    bottom: measured.height,
  };
  const focus = HOME_EXAMPLES.find(({ path }) => path === example)?.focus;
  const group = geometry.pockets.find(({ id }) => id === focus);
  const reach = {
    left: area.left,
    top: area.top,
    right: measured.width + 2000,
    bottom: measured.height + 2000,
  };
  let { tx, ty } = carving.frame;
  if (group) {
    const best = bleedOffset(geometry, group, seen, reach);
    tx = best.tx;
    ty = best.ty;
  }
  const hidden = hiddenAt(geometry, { tx, ty }, reach);
  // A key may run off the slab's edge, but a channel only shows between
  // two keys that are both on it, and a channel's name only whole.
  const offSlab = new Set(
    geometry.tiles
      .filter((tile) => keyOnShow(tile, tx, ty, seen) < MIN_BLEED)
      .map(({ id }) => id),
  );
  for (const id of offSlab) hidden.add(id);
  for (const groove of geometry.grooves)
    if (offSlab.has(groove.from) || offSlab.has(groove.to))
      hidden.add(groove.id);
  for (const label of geometry.labels)
    if (
      label.x + tx < seen.left + 8 ||
      label.y + ty < seen.top + 8 ||
      label.x + label.w + tx > seen.right - 8 ||
      label.y + label.h + ty > seen.bottom - 8
    )
      hidden.add(label.id);
  hideLoose(geometry, hidden);
  return { ...carving, frame: { ...carving.frame, tx, ty, hidden } };
}

/** A key cut by the slab's edge shows when at least this much of it is
 *  on the slab; a thinner sliver reads as a mistake. */
const MIN_BLEED = 0.45;

/** How much of a key is on show at an offset, from 0 to 1: none when
 *  it is cut by the strip's near edges (by the words), where
 *  a cut key reads as a mistake; it may run off the far ones. */
function keyOnShow(
  box: { x: number; y: number; w: number; h: number },
  tx: number,
  ty: number,
  seen: FrameArea,
) {
  if (box.x + tx < seen.left - 0.5 || box.y + ty < seen.top - 0.5) return 0;
  return onShow(box, tx, ty, seen);
}

/** How much of a box is on the slab at an offset, from 0 to 1. */
function onShow(
  box: { x: number; y: number; w: number; h: number },
  tx: number,
  ty: number,
  seen: FrameArea,
) {
  const x0 = Math.max(box.x + tx, seen.left);
  const x1 = Math.min(box.x + box.w + tx, seen.right);
  const y0 = Math.max(box.y + ty, seen.top);
  const y1 = Math.min(box.y + box.h + ty, seen.bottom);
  if (x1 <= x0 || y1 <= y0) return 0;
  return ((x1 - x0) * (y1 - y0)) / (box.w * box.h);
}

/**
 * Where the diagram goes on wide screens: its chosen group mostly on
 * the slab, and the rest placed to show as much of the diagram as it
 * can, whole keys and keys running off the edge (never slivers of one),
 * each group on show with its name.
 */
function bleedOffset(
  geometry: CarvedGeometry,
  group: CarvedGeometry["pockets"][number],
  seen: FrameArea,
  reach: FrameArea,
) {
  const height = seen.bottom - seen.top;
  const scoreAt = (tx: number, ty: number) => {
    if (onShow(group, tx, ty, seen) < 0.4) return -Infinity;
    const hidden = hiddenAt(geometry, { tx, ty }, reach);
    if (hidden.has(group.id)) return -Infinity;
    // Ties go to the crop with the group nearest the strip's top left.
    let score =
      -0.004 *
      (Math.abs(group.x + tx - seen.left) + Math.abs(group.y + ty - seen.top));
    const shown = new Set<string>();
    for (const tile of geometry.tiles) {
      const part = keyOnShow(tile, tx, ty, seen);
      if (hidden.has(tile.id) || (part === 0 && onShow(tile, tx, ty, seen))) {
        // A hole where a key would be.
        score -= 3;
        continue;
      }
      if (part > 0.999) score += 10;
      else if (part >= MIN_BLEED) score += 5;
      else if (part > 0) score -= 6;
      if (part >= MIN_BLEED) shown.add(tile.id);
    }
    for (const groove of geometry.grooves)
      if (shown.has(groove.from) && shown.has(groove.to)) score += 2;
    for (const pocket of geometry.pockets) {
      if (hidden.has(pocket.id) || onShow(pocket, tx, ty, seen) === 0) continue;
      score += onShow(pocket.labelBox, tx, ty, seen) === 1 ? 4 : -30;
    }
    return score;
  };
  // Coarse, then fine around the best.
  let best = { tx: 0, ty: 0, score: -Infinity };
  const consider = (tx: number, ty: number) => {
    const score = scoreAt(Math.round(tx), Math.round(ty));
    if (score > best.score)
      best = { tx: Math.round(tx), ty: Math.round(ty), score };
  };
  const x0 = seen.left - group.x - group.w * 0.6;
  const x1 = seen.right - group.x - group.w * 0.4;
  const y0 = seen.top - group.y - group.h * 0.6;
  const y1 = seen.top - group.y + height * 0.5;
  for (let tx = x0; tx <= x1; tx += 32)
    for (let ty = y0; ty <= y1; ty += 32) consider(tx, ty);
  if (best.score === -Infinity)
    return {
      tx: Math.round(seen.left - group.x),
      ty: Math.round(seen.top - group.y),
    };
  const { tx: cx, ty: cy } = best;
  for (let dx = -32; dx <= 32; dx += 8)
    for (let dy = -32; dy <= 32; dy += 8) consider(cx + dx, cy + dy);
  return best;
}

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
  const scales = DESK_SCALES;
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
      const framed = frameDiagram(geometry, measured.area, {
        focusGroup,
        measure,
      });
      const score =
        framed.score -
        (scales[0]! - scale) * SHRINK_COST -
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
  if (best && measured.stacked) {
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
  if (best && measured.stacked) {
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
  if (best && !measured.stacked) best = bleed(best, measured, example);
  return best;
}

/** Each example carved for a slab once: pointing back at a pill, or at
 *  one carved ahead while the page was idle, shows it at once. */
const CARVINGS = new Map<string, Carving | null>();
const carvingKey = (path: HomeExamplePath, at: Measured) =>
  [
    path,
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

  // Carve the example at a few scales (text keeps its size; only the
  // spacing shrinks) and keep the one that frames best in this slab.
  const measure = useTextMeasure();
  const carved = useMemo(
    () => (measure && measured ? carvingFor(example, measured, measure) : null),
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

  // The pill marked as on show runs ahead of the diagram while the slab
  // moves on by itself: it lights first, then the diagram follows it.
  const [picked, setPicked] = useState<HomeExamplePath | null>(null);
  // How the example on show arrived: a hover swaps it quickly, the slab
  // moving on by itself fades it in slowly. The first one can't be in the
  // server's HTML (it is carved for this window, in its fonts), so it fades
  // in where it stands: nothing on a page that is loading may move.
  const [arrival, setArrival] = useState<"first" | "hover" | "auto">("first");
  const windowRef = useRef<HTMLDivElement>(null);
  const landTimer = useRef(0);
  // An example landed: the window shows again (the new plane fades itself
  // in from the same frame, so the two never blink).
  useLayoutEffect(() => {
    delete windowRef.current?.dataset.leaving;
  }, [example]);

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
  const exampleRef = useRef(example);
  useLayoutEffect(() => {
    exampleRef.current = example;
  });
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

  const plane = geometry && frame && hidden && (
    <div ref={windowRef} className={styles.window} data-arrival={arrival}>
      <div className={styles.plane}>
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
