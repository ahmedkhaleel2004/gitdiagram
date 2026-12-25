"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

import type { CarvedLayout } from "~/features/diagram/carved-layout";
import { frameDial } from "~/lib/frame-style";
import { cn } from "~/lib/utils";

import {
  carveLayout,
  channelTrims,
  cutPathAroundBoxes,
  shaftPath,
  tipSize,
  type CarvedGeometry,
  type CarvedGroove,
  type CarvedTile,
  type CutoutBox,
  type Measure,
  type Rect,
} from "./carved-geometry";
import { pathCorners } from "~/features/diagram/carved-layout";
import { createTextMeasure } from "./text-measure";
import styles from "./carved-diagram.module.css";

/*
 * A diagram drawn E6's way: groups milled in as pockets, parts raised as keys
 * that open their file, connections engraved as channels. Pointing at (or
 * focusing) a key pours purple along each of its channels in the direction
 * it runs and lights the arrowheads; the key itself gets a purple rim.
 *
 *   const geometry = useCarvedGeometry(layout, 0.6);
 *   return geometry ? <CarvedDiagram geometry={geometry} /> : null;
 *
 * The plane is drawn at its natural size (geometry.bounds); place, pan or
 * zoom it with your own wrapper. `layout` comes from extractLayout()
 * (src/features/diagram/extract-layout.ts).
 */

/** One shared measurer per text size (`--carve-text`), made once per visit. */
const sharedMeasures = new Map<number, Measure>();
const sharedMeasurePromises = new Map<number, Promise<Measure>>();

function createSharedMeasure(size = 1): Promise<Measure> {
  const ready = sharedMeasures.get(size);
  if (ready) return Promise.resolve(ready);
  const pending = sharedMeasurePromises.get(size);
  if (pending) return pending;
  const promise = createTextMeasure(styles, size).then((fn) => {
    sharedMeasures.set(size, fn);
    return fn;
  });
  sharedMeasurePromises.set(size, promise);
  return promise;
}

/**
 * Shared text measurer for carved diagrams at the standard size, made once
 * per page visit once fonts are loaded. Avoids creating DOM probes and
 * awaiting font promises on every hover preview or diagram mount.
 */
export function getSharedTextMeasure(): Promise<Measure> {
  return createSharedMeasure(1);
}

/** The shared measurer at the standard size if it is made already, else null. */
export function readySharedTextMeasure(): Measure | null {
  return sharedMeasures.get(1) ?? null;
}

/**
 * Text widths from the real fonts and styles, measured once per string;
 * null until the fonts are in (and on the server). Pass it to carveLayout
 * to carve one layout several ways. `size` draws every name that much
 * bigger than the standard (1); the carving and the drawing follow it.
 */
export function useTextMeasure(size = 1): Measure | null {
  const [measure, setMeasure] = useState<Measure | null>(() =>
    typeof document !== "undefined" ? (sharedMeasures.get(size) ?? null) : null,
  );
  useEffect(() => {
    const ready = sharedMeasures.get(size);
    if (ready) {
      setMeasure(() => ready);
      return;
    }
    let cancelled = false;
    void createSharedMeasure(size).then((fn) => {
      if (!cancelled) setMeasure(() => fn);
    });
    return () => {
      cancelled = true;
    };
  }, [size]);
  return measure;
}

/**
 * The geometry for a layout at a scale (diagram units → CSS pixels), once
 * the fonts are in. Null until then, and on the server.
 */
export function useCarvedGeometry(
  layout: CarvedLayout | null,
  scale: number,
): CarvedGeometry | null {
  const measure = useTextMeasure();
  return useMemo(
    () => (layout && measure ? carveLayout(layout, { scale, measure }) : null),
    [layout, measure, scale],
  );
}

interface CarvedDiagramProps {
  geometry: CarvedGeometry;
  /** Ids of keys, pockets, channels and labels the page has put out of
   *  view (a channel and its label share the edge's id). */
  hidden?: ReadonlySet<string>;
  /** Raise the keys into place when the geometry changes. */
  rise?: boolean;
  /**
   * Let shadows fall away from the pointer, as if a lamp were moved over
   * the slab. Positions are taken relative to this element (default: the
   * diagram).
   */
  lamp?: boolean | RefObject<HTMLElement | null>;
  /**
   * The surface whose own glow follows the lamp: it gets --e6-lamp-x (how
   * far across the lamp's element it stands, in percent).
   */
  glow?: RefObject<HTMLElement | null>;
  /**
   * Drawn for reading (the repository page): channels cut wider and
   * darker, and the small mono text (files, labels) in a darker ink.
   */
  reading?: boolean;
  /**
   * A picture only, drawn once on the server (the repository page's first
   * drawing): without the inlays and lit heads a pointer pours in, which
   * show nothing until then.
   */
  still?: boolean;
  /**
   * Draw only what lies in this box (the plane's own units), as a picture
   * cropped to it shows: the rest is left out of the page.
   */
  only?: Rect;
  /** More style for a key (the page's first drawing places its lamp). */
  tileStyle?: (tile: CarvedTile) => CSSProperties | undefined;
  className?: string;
  style?: CSSProperties;
}

const ARROW_ICON = (
  <svg
    viewBox="0 0 10 10"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    aria-hidden="true"
  >
    <path d="M3 7l4-4M3.5 3H7v3.5" />
  </svg>
);

const matches = (query: string) =>
  typeof window.matchMedia === "function" && window.matchMedia(query).matches;

/** How far past a name's plate the channel under it is cut away. */
const LABEL_HALO = 2;

const RISE_STEP_MS = 55;
const RISE_START_MS = 40;
/** How far the light leans (--lx, --ly: a direction of this length). */
const LIGHT = 1.1;

const toneClass = (tone: string | undefined) =>
  tone ? styles[tone] : undefined;

export function CarvedDiagram({
  geometry,
  hidden,
  rise = true,
  lamp = false,
  glow,
  reading = false,
  still = false,
  only,
  tileStyle,
  className,
  style,
}: CarvedDiagramProps) {
  const planeRef = useRef<HTMLDivElement>(null);
  // Where the lamp is: kept when the diagram changes (a home example
  // swapped in), so its shadows don't snap back to the start.
  const lampRef = useRef({ x: 0.25, y: -0.4, tx: 0.25, ty: -0.4 });
  const inlays = useRef(new Map<string, SVGPathElement>());
  const tips = useRef(new Map<string, SVGPathElement>());
  const labelEls = useRef(new Map<string, HTMLSpanElement>());
  const { tiles, pockets, grooves, labels, bounds } = geometry;
  const tip = tipSize(reading);
  const tipPath = `M0,0 L${-tip.length},${-tip.half} L${-tip.length},${tip.half} Z`;
  // Each stroke stops at its head's base (channelTrims) and cuts cleanly
  // around stamped labels and group names (no full-canvas SVG <mask>).
  const shafts = useMemo(() => {
    const trims = channelTrims(reading);
    const cutouts: CutoutBox[] = [
      ...labels.map((box) => ({
        x: box.x - LABEL_HALO,
        y: box.y - LABEL_HALO + 1,
        w: box.w + LABEL_HALO * 2,
        h: box.h + LABEL_HALO * 2 - 2,
        rx: 7,
      })),
      ...pockets.map(({ labelBox: box }) => ({
        x: box.x,
        y: box.y + 1,
        w: box.w,
        h: box.h - 2,
        rx: 5,
      })),
    ];
    const lipPad = reading ? 1 : 0.8;
    const floorPad = reading ? 2.5 : 2;
    const linePad = reading ? 0.875 : 0.65;
    const inlayPad = reading ? 1.3 : 1.1;
    return new Map(
      grooves.map((groove) => {
        const lineShaft = shaftPath(groove.d, trims.line);
        return [
          groove.id,
          {
            line: cutPathAroundBoxes(lineShaft, cutouts, 0.5, 0.9, linePad),
            inlay: cutPathAroundBoxes(lineShaft, cutouts, 0, 0, inlayPad),
            floor: cutPathAroundBoxes(
              shaftPath(groove.d, trims.floor),
              cutouts,
              0,
              0,
              floorPad,
            ),
            lip: cutPathAroundBoxes(
              shaftPath(groove.d, trims.lip),
              cutouts,
              -0.9,
              -1.7,
              lipPad,
            ),
          },
        ];
      }),
    );
  }, [grooves, labels, pockets, reading]);
  // The unlit head sits in the line's layer, which is drawn shifted up and
  // left (the cut): undo that, so the head stays on the line's true end.
  const tipAt = (groove: CarvedGroove) =>
    `translate(${(groove.tip.x + 0.5).toFixed(1)} ${(groove.tip.y + 0.9).toFixed(1)}) rotate(${groove.tip.angle.toFixed(1)})`;

  // Channels touching each key, for the pour.
  const byTile = new Map<string, CarvedGroove[]>();
  for (const groove of grooves) {
    for (const id of [groove.from, groove.to]) {
      const list = byTile.get(id);
      if (list) list.push(groove);
      else byTile.set(id, [groove]);
    }
  }

  const light = (tileId: string, on: boolean) => {
    // A touch opens the whole viewer while selecting this key. Light all
    // its paths immediately, without repainting the SVG on every frame.
    const still = matches(
      "(prefers-reduced-motion: reduce), (pointer: coarse)",
    );
    const touching = byTile.get(tileId);
    if (!touching?.length) return;
    // Read every length before changing strokes, so each channel doesn't
    // force layout again for the previous channel's changes.
    const lengths =
      on && !still
        ? touching.map(({ id }) => inlays.current.get(id)?.getTotalLength?.())
        : [];
    for (const [index, groove] of touching.entries()) {
      const inlay = inlays.current.get(groove.id);
      const tip = tips.current.get(groove.id);
      if (!inlay || !tip) continue;
      const length = lengths[index];
      if (length !== undefined) {
        // The purple runs down the channel from the part that sends to the
        // part that receives; the arrowhead lights as it arrives.
        const ms = Math.round(Math.min(720, 280 + length * 1.1));
        const wasOn = inlay.dataset.on === "true";
        inlay.style.transition = "opacity 100ms ease";
        inlay.style.strokeDasharray = `${length} ${length}`;
        // Explicit keyframes avoid forcing layout to establish the first stroke.
        if (!wasOn)
          inlay.animate?.(
            [{ strokeDashoffset: String(length) }, { strokeDashoffset: "0" }],
            { duration: ms, easing: "cubic-bezier(0.33, 1, 0.68, 1)" },
          );
        tip.style.transitionDelay = `${Math.round(ms * 0.55)}ms`;
      } else if (!on && !still) {
        inlay.style.transition = "opacity 200ms ease";
        tip.style.transitionDelay = "0ms";
      }
      inlay.dataset.on = String(on);
      tip.dataset.on = String(on);
      const label = labelEls.current.get(groove.id);
      if (label) label.dataset.on = String(on);
    }
  };

  // Rise: keys start flush and lift into place, nearest the entry first.
  useLayoutEffect(() => {
    const plane = planeRef.current;
    if (!plane || !rise) return;
    if (matches("(prefers-reduced-motion: reduce)")) return;
    const keys = [...plane.querySelectorAll<HTMLElement>(`.${styles.tile}`)];
    plane.dataset.flat = "true";
    for (const key of keys) {
      const depth = Number(key.dataset.depth ?? 0);
      key.style.transitionDelay = `${depth * RISE_STEP_MS + RISE_START_MS}ms`;
    }
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        plane.dataset.flat = "false";
      });
    });
    const clear = window.setTimeout(() => {
      for (const key of keys) key.style.transitionDelay = "";
    }, 1200);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      clearTimeout(clear);
      for (const key of keys) key.style.transitionDelay = "";
      plane.dataset.flat = "false";
    };
  }, [geometry, rise]);

  // The lamp: eased toward the pointer, like a real lamp being moved.
  useEffect(() => {
    const plane = planeRef.current;
    if (!plane || !lamp) return;
    const fine = matches("(hover: hover) and (pointer: fine)");
    const still = matches("(prefers-reduced-motion: reduce)");
    if (!fine || still) return;
    const frame = () =>
      (typeof lamp === "object" ? lamp.current : null) ?? plane;
    const keys = [...plane.querySelectorAll<HTMLElement>(`.${styles.tile}`)];
    // The keys stay put for this carving. Never interleave style writes
    // with forced layout reads on every frame of pointer movement.
    const centers = keys.map((key) => {
      const face = key.querySelector<HTMLElement>(`.${styles.face}`)!;
      return {
        x: key.offsetLeft + key.offsetWidth / 2,
        y: key.offsetTop + key.offsetHeight / 2,
        turnX: frameDial(face, "--lx", -LIGHT, LIGHT),
        turnY: frameDial(face, "--ly", 0, LIGHT),
        // The light it is drawn in now.
        lx: "",
        ly: "",
      };
    });
    let glowX = "";
    const state = lampRef.current;
    let raf = 0;
    const update = () => {
      const box = frame().getBoundingClientRect();
      const lx = box.left + state.x * box.width;
      const ly = box.top + state.y * box.height;
      const planeBox = plane.getBoundingClientRect();
      for (const center of centers) {
        const cx = planeBox.left + center.x;
        const cy = planeBox.top + center.y;
        const length = Math.hypot(cx - lx, cy - ly) || 1;
        const ux = (cx - lx) / length;
        // The lamp stays above the slab: shadows always fall downward.
        const uy = Math.max((cy - ly) / length, 0.35);
        const m = Math.hypot(ux, uy);
        const nextLx = ((ux / m) * LIGHT).toFixed(3);
        const nextLy = ((uy / m) * LIGHT).toFixed(3);
        if (nextLx === center.lx && nextLy === center.ly) continue;
        center.lx = nextLx;
        center.ly = nextLy;
        center.turnX(nextLx);
        center.turnY(nextLy);
      }
      const nextGlowX = (state.x * 100).toFixed(1);
      if (nextGlowX === glowX) return;
      glowX = nextGlowX;
      // Far past both edges: the mouse may be anywhere in the window.
      if (glow?.current)
        frameDial(glow.current, "--e6-lamp-x", -1000, 1000, "%")(glowX);
    };
    const tick = () => {
      state.x += (state.tx - state.x) * 0.08;
      state.y += (state.ty - state.y) * 0.08;
      update();
      raf =
        Math.abs(state.tx - state.x) + Math.abs(state.ty - state.y) > 0.002
          ? requestAnimationFrame(tick)
          : 0;
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const box = frame().getBoundingClientRect();
      state.tx = (event.clientX - box.left) / box.width;
      state.ty = Math.min((event.clientY - box.top) / box.height - 0.55, 0.2);
      if (!raf) raf = requestAnimationFrame(tick);
    };
    update();
    window.addEventListener("pointermove", onMove, { passive: true });
    // The slab still settling (what is under the diagram coming in) moves
    // the lamp with it: shadows follow its real size, not a passing one.
    const settle =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (!raf) update();
          });
    settle?.observe(frame());
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
      settle?.disconnect();
    };
  }, [geometry, glow, lamp]);

  const isHidden = (id: string) => hidden?.has(id) ?? false;
  // What is drawn: all of it, or what lies in `only`.
  const inView = (box: Rect) =>
    !only ||
    (box.x < only.x + only.w &&
      box.x + box.w > only.x &&
      box.y < only.y + only.h &&
      box.y + box.h > only.y);
  const shownPockets = only ? pockets.filter(inView) : pockets;
  const shownLabels = only ? labels.filter(inView) : labels;
  const shownTiles = only ? tiles.filter(inView) : tiles;
  const shownGrooves = only
    ? grooves.filter((groove) => {
        const points = pathCorners(groove.d);
        const xs = points.map((point) => point[0]);
        const ys = points.map((point) => point[1]);
        const x = Math.min(...xs);
        const y = Math.min(...ys);
        // Past its ends by a head's length.
        return inView({
          x: x - 10,
          y: y - 10,
          w: Math.max(...xs) - x + 20,
          h: Math.max(...ys) - y + 20,
        });
      })
    : grooves;
  // A group takes the colour its keys share (the compiler colours keys by
  // group): the commonest tone among them, neutral when there is none.
  const toneOf = new Map<string, string | undefined>();
  const tileTone = new Map(tiles.map((tile) => [tile.id, tile.tone]));
  for (const pocket of pockets) {
    const counts = new Map<string, number>();
    for (const id of pocket.members) {
      const tone = tileTone.get(id);
      if (tone && tone !== "toneNeutral")
        counts.set(tone, (counts.get(tone) ?? 0) + 1);
    }
    let best: string | undefined;
    for (const [tone, count] of counts)
      if (!best || count > counts.get(best)!) best = tone;
    toneOf.set(pocket.id, best);
  }
  // A name inside a group sits on the group's own colour: the innermost
  // (smallest) group around it.
  const pocketOf = (box: { x: number; y: number; w: number; h: number }) => {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    let found: (typeof pockets)[number] | undefined;
    for (const pocket of pockets)
      if (
        !isHidden(pocket.id) &&
        cx > pocket.x &&
        cx < pocket.x + pocket.w &&
        cy > pocket.y &&
        cy < pocket.y + pocket.h &&
        (!found || pocket.w * pocket.h < found.w * found.h)
      )
        found = pocket;
    return found;
  };

  return (
    <div
      ref={planeRef}
      className={cn(styles.plane, className)}
      data-reading={reading || undefined}
      style={
        {
          width: bounds.x1 + 16,
          height: bounds.y1 + 16,
          ...(geometry.text && geometry.text !== 1
            ? { "--carve-text": geometry.text }
            : null),
          ...style,
        } as CSSProperties
      }
    >
      {shownPockets.map((pocket) => (
        <div
          key={pocket.id}
          className={cn(styles.pocket, toneClass(toneOf.get(pocket.id)))}
          data-pocket={pocket.id}
          data-ghost={isHidden(pocket.id) || undefined}
          style={{
            left: pocket.x,
            top: pocket.y,
            width: pocket.w,
            height: pocket.h,
          }}
        >
          {/* Where its labelBox says (a viewer may move it off a channel). */}
          <span
            className={styles.groupName}
            style={{ left: pocket.labelBox.x - pocket.x + 6 }}
          >
            {pocket.label}
          </span>
        </div>
      ))}

      <svg
        className={styles.cuts}
        width={bounds.x1 + 16}
        height={bounds.y1 + 16}
        aria-hidden="true"
      >
        <g className={styles.layerHi} transform="translate(0.9 1.7)">
          {shownGrooves.map((groove) => (
            <path
              key={groove.id}
              d={shafts.get(groove.id)?.lip}
              className={styles.grooveHi}
              data-ghost={isHidden(groove.id) || undefined}
              fill="none"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeDasharray={groove.dashed ? "2 7" : undefined}
            />
          ))}
        </g>
        <g className={styles.layerFloor}>
          {shownGrooves.map((groove) => (
            <path
              key={groove.id}
              d={shafts.get(groove.id)?.floor}
              className={styles.grooveFloor}
              data-ghost={isHidden(groove.id) || undefined}
              fill="none"
              strokeWidth={4}
              strokeLinecap="round"
              strokeDasharray={groove.dashed ? "2 7" : undefined}
            />
          ))}
        </g>
        <g className={styles.layerGroove} transform="translate(-0.5 -0.9)">
          {shownGrooves.map((groove) => (
            <path
              key={groove.id}
              d={shafts.get(groove.id)?.line}
              className={styles.groove}
              data-ghost={isHidden(groove.id) || undefined}
              fill="none"
              strokeWidth={1.3}
              strokeLinecap="round"
              strokeDasharray={groove.dashed ? "2 7" : undefined}
            />
          ))}
          {/* The heads, in the same layer as their lines: the layer's
            one opacity covers both, so a head never doubles over its
            line's end. */}
          {shownGrooves.map((groove) => (
            <path
              key={groove.id}
              d={tipPath}
              className={styles.head}
              data-ghost={
                isHidden(groove.to) || isHidden(groove.id) || undefined
              }
              transform={tipAt(groove)}
            />
          ))}
        </g>
        {!still && (
          <>
            <g>
              {shownGrooves.map((groove) => (
                <path
                  key={groove.id}
                  ref={(el) => {
                    if (el) inlays.current.set(groove.id, el);
                    else inlays.current.delete(groove.id);
                  }}
                  d={shafts.get(groove.id)?.inlay}
                  className={styles.inlay}
                  data-ghost={isHidden(groove.id) || undefined}
                  fill="none"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                />
              ))}
            </g>
            <g>
              {shownGrooves.map((groove) => (
                <path
                  key={groove.id}
                  ref={(el) => {
                    if (el) tips.current.set(groove.id, el);
                    else tips.current.delete(groove.id);
                  }}
                  d={tipPath}
                  className={styles.tip}
                  data-ghost={
                    isHidden(groove.to) || isHidden(groove.id) || undefined
                  }
                  transform={`translate(${groove.tip.x.toFixed(1)} ${groove.tip.y.toFixed(1)}) rotate(${groove.tip.angle.toFixed(1)})`}
                />
              ))}
            </g>
          </>
        )}
      </svg>

      {shownLabels.map((label) => {
        const pocket = pocketOf(label);
        return (
          <span
            key={label.id}
            ref={(el) => {
              if (el) labelEls.current.set(label.id, el);
              else labelEls.current.delete(label.id);
            }}
            className={cn(
              styles.label,
              pocket && toneClass(toneOf.get(pocket.id)),
            )}
            data-surface={pocket ? "pocket" : undefined}
            data-ghost={isHidden(label.id) || undefined}
            style={{ left: label.x, top: label.y, width: label.w }}
          >
            {label.text}
          </span>
        );
      })}

      {shownTiles.map((tile) => {
        const ghost = isHidden(tile.id);
        const classes = cn(
          styles.tile,
          styles[tile.tone],
          tile.round && styles.round,
          tile.wrap && styles.wrap,
        );
        const box = {
          left: tile.x,
          top: tile.y,
          width: tile.w,
          height: tile.h,
          ...tileStyle?.(tile),
        };
        const body = (
          <>
            <i className={styles.face} />
            <b>{tile.title}</b>
            {tile.file && (
              <small>
                <span>
                  {tile.fileWrap
                    ? // Broken only after a / _ . or - (wrapFiles).
                      tile.file
                        .split(/(?<=[/_.-])/)
                        .flatMap((part, index) =>
                          index ? [<wbr key={index} />, part] : [part],
                        )
                    : tile.file}
                </span>
                {tile.href && ARROW_ICON}
              </small>
            )}
          </>
        );
        if (!tile.href) {
          return (
            <div
              key={tile.id}
              className={classes}
              style={box}
              data-depth={tile.depth}
              data-shape={tile.shape}
              data-tone={tile.tone}
              data-file-wrap={tile.fileWrap || undefined}
              data-ghost={ghost || undefined}
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch") light(tile.id, true);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType !== "touch") light(tile.id, false);
              }}
            >
              {body}
            </div>
          );
        }
        return (
          <a
            key={tile.id}
            href={tile.href}
            target="_blank"
            rel="noopener noreferrer"
            className={classes}
            style={box}
            data-depth={tile.depth}
            data-shape={tile.shape}
            data-tone={tile.tone}
            data-file-wrap={tile.fileWrap || undefined}
            data-ghost={ghost || undefined}
            tabIndex={ghost ? -1 : undefined}
            aria-hidden={ghost || undefined}
            aria-label={
              tile.file
                ? `${tile.title}, open ${tile.file} on GitHub`
                : `${tile.title}, open on GitHub`
            }
            onPointerEnter={(event) => {
              if (event.pointerType !== "touch") light(tile.id, true);
            }}
            onPointerLeave={(event) => {
              if (event.pointerType !== "touch") light(tile.id, false);
            }}
            onFocus={() => light(tile.id, true)}
            onBlur={() => light(tile.id, false)}
          >
            {body}
          </a>
        );
      })}
    </div>
  );
}
