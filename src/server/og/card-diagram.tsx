import type { CSSProperties, ReactNode } from "react";

import {
  cutPathAroundBoxes,
  shaftPath,
  tipSize,
  type CarvedGeometry,
  type CarvedPocket,
  type CarvedTile,
  type CutoutBox,
  type Rect,
} from "~/components/e6/carved-geometry";
import { VIEWER_TEXT } from "~/components/mermaid-diagram-carving";
import { carveForViewer } from "~/components/mermaid-diagram-layout";
import type { CarvedTone } from "~/features/diagram/carved-layout";
import { checkLayout } from "~/features/diagram/layout-check";
import { sanitizeMermaidSourceForRender } from "~/features/diagram/mermaid-security";
import { checkTextWidths, widthsMeasure } from "~/features/diagram/text-widths";
import { canDrawText, E6, MONO } from "~/server/og/e6";

/*
 * A repository's real diagram on its share card: the repository page's own
 * carving of the stored layout (src/server/diagram-layout/), its keys,
 * groups, channels and labels at the page's text sizes, seen through a
 * window over the part a visitor meets first, a little bigger than the page
 * draws it. Plain fills and strokes only (no shadows or filters: e6.tsx
 * says why), and only what the window shows is drawn.
 */

/** The page carves a repository's diagram at about this spacing. */
const CARVE_SCALE = 0.8;
/** A diagram small enough to show whole may be drawn up to this big. */
const MAX_ZOOM = 1.7;
/** Room kept around a diagram shown whole, in the card's pixels. */
const WHOLE_PAD = 36;

const T = VIEWER_TEXT;

export const shade = (alpha: number) => `rgba(52, 22, 94, ${alpha})`;

/** The carved tones, as the page mixes them in light mode
 *  (carved-diagram.module.css, worked out in OKLab). */
const TONES: Record<
  Exclude<CarvedTone, "toneNeutral">,
  {
    top: string;
    bottom: string;
    side: string;
    ring: string;
    file: string;
    pocket: string;
    name: string;
  }
> = {
  toneBlue: {
    top: "#ebefff",
    bottom: "#d3d9fb",
    side: "#a2abe0",
    ring: "rgba(66, 48, 129, 0.33)",
    file: "#5b608f",
    pocket: "#d9e1fb",
    name: "#4d66b2",
  },
  toneAmber: {
    top: "#fbf2ec",
    bottom: "#f1ded8",
    side: "#ceb3af",
    ring: "rgba(89, 59, 100, 0.33)",
    file: "#816864",
    pocket: "#f5e5dc",
    name: "#a5774a",
  },
  toneMint: {
    top: "#eaf3f0",
    bottom: "#d2e0df",
    side: "#a0b6b9",
    ring: "rgba(62, 61, 106, 0.33)",
    file: "#586b6d",
    pocket: "#d8e8e2",
    name: "#417f65",
  },
  toneRose: {
    top: "#fdebf1",
    bottom: "#f4d1e2",
    side: "#d1a0bd",
    ring: "rgba(91, 42, 107, 0.33)",
    file: "#835670",
    pocket: "#f8dae4",
    name: "#a54d6d",
  },
  toneIndigo: {
    top: "#eeecff",
    bottom: "#d9d3fc",
    side: "#aca2e1",
    ring: "rgba(72, 40, 129, 0.33)",
    file: "#645890",
    pocket: "#dfdcfc",
    name: "#6553b3",
  },
  toneTeal: {
    top: "#eaf2f6",
    bottom: "#d1dfea",
    side: "#9fb3c9",
    ring: "rgba(62, 58, 115, 0.33)",
    file: "#57687b",
    pocket: "#d7e6ec",
    name: "#3e7985",
  },
};

const PLAIN = {
  top: E6.tileTop,
  bottom: E6.tileBot,
  side: "#d7cfe6",
  ring: E6.edge,
  // The page's reading ink for small text: muted mixed toward ink-2.
  file: "#5d536b",
  pocket: E6.pocket,
  name: E6.ink2,
};

const toneOf = (tone: CarvedTone | undefined) =>
  tone && tone !== "toneNeutral" ? TONES[tone] : PLAIN;

export interface CardDiagram {
  geometry: CarvedGeometry;
  /** The part of the plane the card shows, in the plane's pixels. */
  window: Rect;
  /** Card pixels per plane pixel. */
  zoom: number;
  /** Each pocket's tone: its keys' commonest (carved-diagram.tsx). */
  pocketTones: Record<string, CarvedTone>;
}

type CardDiagramResult =
  | { diagram: CardDiagram; problem?: undefined }
  | { diagram?: undefined; problem: string };

function pocketTones(geometry: CarvedGeometry): Record<string, CarvedTone> {
  const tileTone = new Map(geometry.tiles.map((tile) => [tile.id, tile.tone]));
  const tones: Record<string, CarvedTone> = {};
  for (const pocket of geometry.pockets) {
    const counts = new Map<CarvedTone, number>();
    for (const id of pocket.members) {
      const tone = tileTone.get(id);
      if (tone && tone !== "toneNeutral")
        counts.set(tone, (counts.get(tone) ?? 0) + 1);
    }
    let best: CarvedTone = "toneNeutral";
    for (const [tone, count] of counts)
      if (best === "toneNeutral" || count > counts.get(best)!) best = tone;
    tones[pocket.id] = best;
  }
  return tones;
}

/** Zooms a crop is read at, biggest first: the page's 14px names drawn
 *  at about 18px down to 14px. */
const CROP_ZOOMS = [1.3, 1.2, 1.1, 1.0];
/** A crop shows at least this many whole keys (or every key) if it can. */
const CROP_KEYS = 6;
/** Room kept between a window's edge and a key counted whole. */
const CROP_MARGIN = 14;

/**
 * The `w` by `h` window over the top of `geometry` that shows the most of
 * it: whole keys count (the entry three times), keys cut by its left edge
 * count against it (the right and bottom edges run off the card and its
 * well, where a cut reads as "more"). Of equals, the leftmost. Returns the
 * window and how many keys it shows whole.
 */
function bestWindow(
  geometry: CarvedGeometry,
  w: number,
  h: number,
): { x: number; y: number; whole: number } {
  const { x0, y0, x1, y1 } = geometry.bounds;
  const pad = CROP_MARGIN;
  // A side the diagram doesn't fill is centred.
  const fixedX = x1 - x0 + pad * 2 <= w ? (x0 + x1) / 2 - w / 2 : null;
  const fixedY = y1 - y0 + pad * 2 <= h ? (y0 + y1) / 2 - h / 2 : null;
  const clampX = (x: number) => Math.max(x0 - pad, Math.min(x1 + pad - w, x));
  const tiles = geometry.tiles;
  const xs =
    fixedX !== null
      ? [fixedX]
      : [
          ...new Set([
            clampX(x0 - pad),
            ...tiles.flatMap((tile) => [
              clampX(tile.x - pad),
              clampX(tile.x + tile.w / 2 - w / 2),
            ]),
          ]),
        ];
  // From the top, where the diagram starts (its entry, as a rule).
  const y = fixedY ?? y0 - pad;
  let best = { x: xs[0]!, whole: 0, score: -Infinity };
  for (const x of xs) {
    let score = 0;
    let whole = 0;
    for (const tile of tiles) {
      const right = tile.x + tile.w;
      const bottom = tile.y + tile.h;
      if (right <= x || tile.x >= x + w || bottom <= y || tile.y >= y + h)
        continue;
      if (tile.x < x + pad) score -= 1.5;
      else if (right <= x + w - pad && bottom <= y + h - pad) {
        whole += 1;
        score += tile.depth === 0 ? 3 : 1;
      }
    }
    if (
      score > best.score + 0.001 ||
      (Math.abs(score - best.score) <= 0.001 && x < best.x)
    )
      best = { x, whole, score };
  }
  if (fixedY !== null) return { x: best.x, y, whole: best.whole };
  // Down to the first thing in the window's own columns, so its top is
  // never left empty by a part far off to one side.
  const shown = (rect: Rect) => rect.x < best.x + w && rect.x + rect.w > best.x;
  const first = Math.min(
    ...tiles.filter(shown).map((tile) => tile.y),
    ...geometry.pockets.filter(shown).map((pocket) => pocket.y),
  );
  const top = Number.isFinite(first)
    ? Math.min(Math.max(y, first - pad), y1 + pad - h)
    : y;
  return { x: best.x, y: Math.max(y, top), whole: best.whole };
}

/**
 * The window over `geometry` a card `room` (its pixels) shows, and how big:
 * a diagram that fits whole at the page's size or bigger is shown whole and
 * centred; a bigger one is cropped (bestWindow) at the biggest zoom whose
 * window still shows CROP_KEYS whole keys.
 */
export function cardWindow(
  geometry: CarvedGeometry,
  room: { width: number; height: number },
): { window: Rect; zoom: number } {
  const { x0, y0, x1, y1 } = geometry.bounds;
  const width = x1 - x0;
  const height = y1 - y0;
  const fit = Math.min(
    (room.width - WHOLE_PAD * 2) / width,
    (room.height - WHOLE_PAD * 2) / height,
  );
  if (fit >= 1) {
    const zoom = Math.min(MAX_ZOOM, fit);
    const w = room.width / zoom;
    const h = room.height / zoom;
    return {
      zoom,
      window: { x: x0 + width / 2 - w / 2, y: y0 + height / 2 - h / 2, w, h },
    };
  }
  const wanted = Math.min(CROP_KEYS, geometry.tiles.length);
  let chosen: { window: Rect; zoom: number } | null = null;
  for (const zoom of CROP_ZOOMS) {
    const w = room.width / zoom;
    const h = room.height / zoom;
    const crop = bestWindow(geometry, w, h);
    chosen = { zoom, window: { x: crop.x, y: crop.y, w, h } };
    if (crop.whole >= wanted) break;
  }
  return chosen!;
}

/**
 * The card's drawing of a stored diagram, or why there is none. The stored
 * layout and text widths are checked as strictly as the repository page
 * checks them (first-drawing.ts): the layout must be this diagram's.
 */
export function prepareCardDiagram(
  stored: { layout: unknown; text?: unknown },
  chart: string,
  room: { width: number; height: number },
): CardDiagramResult {
  const checked = checkLayout(
    stored.layout,
    sanitizeMermaidSourceForRender(chart),
  );
  if (!checked.layout) return { problem: `layout: ${checked.problem}` };
  if (stored.text === undefined) return { problem: "no text widths" };
  const text = checkTextWidths(stored.text, checked.layout, T);
  if (!text.widths) return { problem: text.problem };
  let geometry: CarvedGeometry;
  try {
    geometry = carveForViewer(
      checked.layout,
      CARVE_SCALE,
      widthsMeasure(text.widths),
    );
  } catch (error) {
    return {
      problem: `carving: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!geometry.tiles.length) return { problem: "no parts" };
  const words = [
    ...geometry.tiles.flatMap(({ title, file }) => [title, file ?? ""]),
    ...geometry.labels.map(({ text }) => text),
    ...geometry.pockets.map(({ label }) => label),
  ];
  if (!words.every(canDrawText))
    return { problem: "names in a script pictures can't draw" };
  return {
    diagram: {
      geometry,
      ...cardWindow(geometry, room),
      pocketTones: pocketTones(geometry),
    },
  };
}

const meets = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const contains = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

/** Martian Mono's every character, in ems (its advance, less the
 *  page's -0.01em tracking). */
const MONO_CHARACTER = 0.69;

/**
 * A file name cut short with an ellipsis to fit `width` (the plane's
 * pixels), as the page cuts it. Counted, not clipped: the font is
 * monospaced, and a clip costs Satori a mask per element.
 */
function fileLine(file: string, width: number): string {
  const fits = Math.floor(width / (9.5 * T * MONO_CHARACTER));
  return file.length <= fits
    ? file
    : `${file.slice(0, Math.max(1, fits - 1))}…`;
}

/** File names break only after a / _ . or - (wrapFiles). */
const breakable = (file: string) => file.replace(/([/_.-])/gu, "$1​");

function Key({
  tile,
  at,
  zoom,
}: {
  tile: CarvedTile;
  at: (rect: Rect) => CSSProperties;
  zoom: number;
}) {
  const tone = toneOf(tile.tone);
  const radius = tile.round ? 999 : 10 * zoom;
  const side = 2.5 * zoom;
  const box = at(tile);
  const left = box.left as number;
  const top = box.top as number;
  const width = box.width as number;
  const height = box.height as number;
  return (
    <>
      {/* Its rim, and its side showing below it. */}
      <div
        style={{
          position: "absolute",
          left: left - 1,
          top: top - 1,
          width: width + 2,
          height: height + side + 2,
          borderRadius: radius,
          backgroundColor: tone.ring,
        }}
      />
      <div
        style={{
          position: "absolute",
          left,
          top,
          width,
          height: height + side,
          borderRadius: radius,
          backgroundColor: tone.side,
        }}
      />
      <div
        style={{
          position: "absolute",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: tile.round ? "center" : "flex-start",
          left,
          top,
          width,
          height,
          padding: `0 ${(tile.round ? 8 : 12) * T * zoom}px`,
          gap: 4 * T * zoom,
          borderRadius: radius,
          backgroundColor: tone.bottom,
          backgroundImage: `linear-gradient(180deg, rgba(255, 255, 255, 0.85) 0px, rgba(255, 255, 255, 0.85) 1px, rgba(255, 255, 255, 0) 1px), linear-gradient(180deg, ${tone.top}, ${tone.bottom})`,
          color: E6.ink,
          textAlign: tile.round ? "center" : "left",
        }}
      >
        <div
          style={{
            display: "flex",
            maxWidth: "100%",
            fontSize: 12.5 * T * zoom,
            fontWeight: 600,
            lineHeight: 1.15,
            letterSpacing: "-0.01em",
            // The carving made every key wide enough for its name.
            ...(tile.wrap || tile.round
              ? { justifyContent: tile.round ? "center" : "flex-start" }
              : { whiteSpace: "nowrap" }),
          }}
        >
          {tile.title}
        </div>
        {tile.file && (
          <div
            style={{
              display: "flex",
              maxWidth: "100%",
              fontFamily: MONO,
              fontSize: 9.5 * T * zoom,
              lineHeight: 1.37,
              letterSpacing: "-0.01em",
              color: tone.file,
              ...(tile.fileWrap ? {} : { whiteSpace: "nowrap" }),
            }}
          >
            {tile.fileWrap
              ? breakable(tile.file)
              : fileLine(tile.file, tile.w - (tile.round ? 8 : 12) * T * 2)}
          </div>
        )}
      </div>
    </>
  );
}

function Pocket({
  pocket,
  tone,
  at,
  zoom,
}: {
  pocket: CarvedPocket;
  tone: CarvedTone;
  at: (rect: Rect) => CSSProperties;
  zoom: number;
}) {
  const colors = toneOf(tone);
  return (
    <div
      style={{
        position: "absolute",
        display: "flex",
        ...at(pocket),
        borderRadius: 20 * zoom,
        backgroundColor: colors.pocket,
        border: `1px solid ${shade(0.07)}`,
        backgroundImage: `linear-gradient(180deg, ${shade(0.1)} 0px, ${shade(0.04)} ${4 * zoom}px, ${shade(0)} ${12 * zoom}px)`,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: (pocket.labelBox.x - pocket.x + 6) * zoom,
          top: (9 + 3 * T) * zoom,
          display: "flex",
          fontFamily: MONO,
          fontSize: 10 * T * zoom,
          lineHeight: 1.4,
          letterSpacing: "0.07em",
          textTransform: "uppercase",
          whiteSpace: "nowrap",
          color: colors.name,
        }}
      >
        {pocket.label}
      </div>
    </div>
  );
}

/** The diagram in a `width` by `height` window of the card. */
export function CardDiagramDrawing({
  diagram,
  width,
  height,
  surface,
}: {
  diagram: CardDiagram;
  width: number;
  height: number;
  /** The colour behind it, under labels outside any group. */
  surface: string;
}) {
  const { geometry, window: view, zoom, pocketTones: tones } = diagram;
  // Drawn a little past the window, so nothing at its edge is cut early.
  const reach: Rect = {
    x: view.x - 40,
    y: view.y - 40,
    w: view.w + 80,
    h: view.h + 80,
  };
  const at = (rect: Rect): CSSProperties => ({
    left: (rect.x - view.x) * zoom,
    top: (rect.y - view.y) * zoom,
    width: rect.w * zoom,
    height: rect.h * zoom,
  });
  const pockets = geometry.pockets.filter((pocket) => meets(pocket, reach));
  const tiles = geometry.tiles.filter((tile) => meets(tile, reach));
  const labels = geometry.labels.filter((label) => meets(label, reach));
  const pocketAround = (rect: Rect) =>
    geometry.pockets.find((pocket) => contains(pocket, rect));
  const grooves = geometry.grooves.filter((groove) => {
    const from = geometry.tiles.find((tile) => tile.id === groove.from);
    const to = geometry.tiles.find((tile) => tile.id === groove.to);
    return (from && meets(from, reach)) || (to && meets(to, reach));
  });
  // Lines stop short of the labels and group names over them.
  const cutouts: CutoutBox[] = [
    ...geometry.labels.map((box) => ({
      x: box.x - 2,
      y: box.y - 1,
      w: box.w + 4,
      h: box.h + 2,
      rx: 7,
    })),
    ...geometry.pockets.map(({ labelBox: box }) => ({
      x: box.x,
      y: box.y + 1,
      w: box.w,
      h: box.h - 2,
      rx: 5,
    })),
  ];
  const tip = tipSize(true);
  const head = `M0,0 L${-tip.length},${-tip.half} L${-tip.length},${tip.half} Z`;
  const paths: ReactNode[] = [];
  const floors: ReactNode[] = [];
  const heads: ReactNode[] = [];
  for (const groove of grooves) {
    const line = cutPathAroundBoxes(
      shaftPath(groove.d, tip.length - 0.5),
      cutouts,
      0,
      0,
      0.875,
    );
    const dash = groove.dashed ? "2 7" : undefined;
    floors.push(
      <path
        key={groove.id}
        d={line}
        fill="none"
        stroke="rgb(66, 34, 110)"
        strokeWidth={5}
        strokeLinecap="round"
        strokeDasharray={dash}
      />,
    );
    paths.push(
      <path
        key={groove.id}
        d={line}
        fill="none"
        stroke="rgb(66, 34, 110)"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeDasharray={dash}
      />,
    );
    heads.push(
      <path
        key={groove.id}
        d={head}
        fill="rgb(66, 34, 110)"
        transform={`translate(${groove.tip.x.toFixed(1)} ${groove.tip.y.toFixed(1)}) rotate(${groove.tip.angle.toFixed(1)})`}
      />,
    );
  }

  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        width,
        height,
      }}
    >
      {pockets.map((pocket) => (
        <Pocket
          key={pocket.id}
          pocket={pocket}
          tone={tones[pocket.id] ?? "toneNeutral"}
          at={at}
          zoom={zoom}
        />
      ))}
      <svg
        width={width}
        height={height}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        style={{ position: "absolute", left: 0, top: 0 }}
      >
        {/* Each layer drawn solid, then laid on at its strength, so
            channels that run together read as one line (as the page). */}
        <g opacity={0.085}>{floors}</g>
        <g opacity={0.36 * 1.45}>
          {paths}
          {heads}
        </g>
      </svg>
      {labels.map((label) => {
        const pocket = pocketAround(label);
        return (
          <div
            key={label.id}
            style={{
              position: "absolute",
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              ...at(label),
              borderRadius: 6 * zoom,
              backgroundColor: pocket
                ? toneOf(tones[pocket.id]).pocket
                : surface,
              fontFamily: MONO,
              fontSize: 9.5 * T * zoom,
              letterSpacing: "-0.01em",
              whiteSpace: "nowrap",
              color: PLAIN.file,
            }}
          >
            {label.text}
          </div>
        );
      })}
      {tiles.map((tile) => (
        <Key key={tile.id} tile={tile} at={at} zoom={zoom} />
      ))}
    </div>
  );
}
