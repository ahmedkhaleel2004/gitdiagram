import {
  channelTrims,
  shaftPath,
  tipSize,
  type CarvedGeometry,
  type Rect,
} from "~/components/e6/carved-geometry";
import {
  CANVAS_PAD,
  canvasSize,
  carvedGeometryOf,
} from "~/components/mermaid-diagram-carved";
import type { PngDrawing } from "~/features/diagram/export";

/*
 * The carved diagram painted onto a canvas for the PNG export, the way the
 * page draws it at rest (carved-diagram.module.css): pockets, channels,
 * stamped labels and raised keys, in the page's current colours and fonts.
 * Keep the numbers here in step with that stylesheet.
 */

type Rgba = [number, number, number, number];

// The resting light: shadows fall down and a little to the right.
const LX = 0.45;
const LY = 1;
const OFFSCREEN = 100_000;

function parseColor(value: string): Rgba | null {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text)?.[1];
  if (hex) {
    const full =
      hex.length <= 4
        ? [...hex].map((digit) => digit + digit).join("")
        : hex.padEnd(8, "f");
    const channel = (index: number) =>
      parseInt(full.slice(index * 2, index * 2 + 2), 16);
    return [channel(0), channel(1), channel(2), channel(3) / 255];
  }
  const numbers = /^rgba?\(([^)]+)\)$/i
    .exec(text)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (!numbers || numbers.length < 3 || numbers.some(Number.isNaN)) return null;
  return [numbers[0]!, numbers[1]!, numbers[2]!, numbers[3] ?? 1];
}

const css = ([r, g, b, a]: Rgba) =>
  `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`;

/**
 * Any CSS colour (oklab, color(), a mix) as rgba(), by painting a pixel;
 * as given where there is no canvas to paint on.
 */
function plainColor(): (value: string) => string {
  const pixel = document.createElement("canvas");
  pixel.width = 1;
  pixel.height = 1;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = pixel.getContext("2d", { willReadFrequently: true });
  } catch {
    context = null;
  }
  return (value) => {
    if (!context || !value) return value;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#000";
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return css([r!, g!, b!, Math.round((a! / 255) * 1000) / 1000]);
  };
}

/** color-mix(in srgb, a, b share) for opaque colours. */
const mix = (a: Rgba, b: Rgba, share: number): Rgba => [
  a[0] + (b[0] - a[0]) * share,
  a[1] + (b[1] - a[1]) * share,
  a[2] + (b[2] - a[2]) * share,
  1,
];

function roundRect(
  path: Path2D | CanvasRenderingContext2D,
  { x, y, w, h }: Rect,
  radius: number,
) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  path.moveTo(x + r, y);
  path.arcTo(x + w, y, x + w, y + h, r);
  path.arcTo(x + w, y + h, x, y + h, r);
  path.arcTo(x, y + h, x, y, r);
  path.arcTo(x, y, x + w, y, r);
  path.closePath();
}

const grow = ({ x, y, w, h }: Rect, by: number): Rect => ({
  x: x - by,
  y: y - by,
  w: w + by * 2,
  h: h + by * 2,
});

const shift = ({ x, y, w, h }: Rect, dx: number, dy: number): Rect => ({
  x: x + dx,
  y: y + dy,
  w,
  h,
});

interface Palette {
  slab: string;
  pocket: string;
  ink: string;
  muted: string;
  /** A connection label's ink, as the page draws it at rest. */
  label: string;
  edge: string;
  lip: string;
  groove: string;
  grooveFloor: string;
  grooveHi: string;
  shade: [number, number, number];
  shadeA: number;
  tones: Record<
    string,
    { top: string; bot: string; side?: string; file?: string }
  >;
  /** Each group's floor and name, as the page colours them (by id). */
  pockets: Map<string, { fill: string; name: string }>;
  fonts: { title: string; file: string; label: string; group: string };
  /** Drawn for reading (data-reading): wider, darker channels. */
  strong: boolean;
}

const TONES = ["blue", "amber", "mint", "rose", "indigo", "teal"];

function readPalette(canvasElement: Element): Palette {
  const style = getComputedStyle(canvasElement);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const shade = token("--e6-shade")
    .split(",")
    .map((part) => Number(part.trim()));
  const font = (selector: string, fallback: string) => {
    const element = canvasElement.querySelector(selector);
    return element ? getComputedStyle(element).fontFamily : fallback;
  };
  const sans = token("--e6-font") || "sans-serif";
  const mono = token("--e6-mono") || "monospace";
  // Colours as the page resolves them (tones are mixed in CSS): read off
  // the drawn keys and groups, then made plain rgba for the canvas.
  const plain = plainColor();
  const tones: Palette["tones"] = {
    toneNeutral: {
      top: token("--e6-tile-top"),
      bot: token("--e6-tile-bot"),
      file: (() => {
        const file = canvasElement.querySelector(
          '[data-tone="toneNeutral"] small',
        );
        return file ? plain(getComputedStyle(file).color) : undefined;
      })(),
    },
  };
  // Resolve all three mixed colours in one style read per tone. Insert
  // every probe first so the browser can calculate styles in one pass.
  const probes = TONES.map((tone) => {
    const name = `tone${tone[0]!.toUpperCase()}${tone.slice(1)}`;
    const tile = canvasElement.querySelector(`[data-tone="${name}"]`);
    if (!tile) return { name, tone };
    const probe = document.createElement("i");
    probe.style.cssText =
      "position:absolute;visibility:hidden;color:var(--tile-top);background-color:var(--tile-bot);border-top-color:var(--tile-side)";
    tile.appendChild(probe);
    return { name, tone, probe, file: tile.querySelector("small") };
  });
  try {
    for (const { name, tone, probe, file } of probes) {
      if (probe) {
        const colors = getComputedStyle(probe);
        tones[name] = {
          top: plain(colors.color),
          bot: plain(colors.backgroundColor),
          side: plain(colors.borderTopColor),
          file: file ? plain(getComputedStyle(file).color) : undefined,
        };
      } else {
        tones[name] = {
          top: token(`--e6-t-${tone}-top`),
          bot: token(`--e6-t-${tone}-bot`),
        };
      }
    }
  } finally {
    for (const { probe } of probes) probe?.remove();
  }
  // Drawn for reading: the line darkened by the plane's --line-a.
  const strongPlane = canvasElement.querySelector('[data-reading="true"]');
  const lineA = strongPlane
    ? Number(getComputedStyle(strongPlane).getPropertyValue("--line-a")) || 1
    : 1;
  const groove = parseColor(token("--e6-groove"));
  const pockets: Palette["pockets"] = new Map();
  for (const element of canvasElement.querySelectorAll("[data-pocket]")) {
    const name = element.querySelector("span");
    pockets.set(element.getAttribute("data-pocket") ?? "", {
      fill: plain(getComputedStyle(element).backgroundColor),
      name: plain(name ? getComputedStyle(name).color : token("--e6-muted")),
    });
  }
  return {
    slab: token("--e6-slab") || "#f3e9fe",
    pocket: token("--e6-pocket"),
    ink: token("--e6-ink"),
    muted: token("--e6-muted"),
    label: (() => {
      const label = canvasElement.querySelector("svg ~ span");
      return label ? plain(getComputedStyle(label).color) : token("--e6-muted");
    })(),
    edge: token("--e6-edge"),
    lip: token("--e6-lip"),
    groove:
      groove && lineA !== 1
        ? css([groove[0], groove[1], groove[2], Math.min(1, groove[3] * lineA)])
        : token("--e6-groove"),
    grooveFloor: token("--e6-groove-floor"),
    grooveHi: token("--e6-groove-hi"),
    shade:
      shade.length === 3 && shade.every(Number.isFinite)
        ? (shade as [number, number, number])
        : [52, 22, 94],
    shadeA: Number(token("--e6-shade-a")) || 1,
    tones,
    pockets,
    fonts: {
      title: font("a > b, div > b", sans),
      file: font("small", mono),
      label: font("svg ~ span", mono),
      group: font("span", mono),
    },
    strong: Boolean(strongPlane),
  };
}

/** Cuts `text` to `width` with an ellipsis. */
function fit(context: CanvasRenderingContext2D, text: string, width: number) {
  if (context.measureText(text).width <= width) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (context.measureText(`${text.slice(0, middle)}…`).width <= width)
      low = middle;
    else high = middle - 1;
  }
  return `${text.slice(0, low).trimEnd()}…`;
}

/**
 * A file name on two lines of `width`: as much as fits on the first, broken
 * after a "-", "_", "." or "/" where one is close, the rest cut to fit.
 */
function splitFile(
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
): string[] {
  let end = text.length;
  while (end > 1 && context.measureText(text.slice(0, end)).width > width)
    end--;
  if (end >= text.length) return [text];
  // Broken only after a / _ . or -, as the page breaks it (wrapFiles).
  const soft = Math.max(
    ...["-", "_", ".", "/"].map((mark) => text.lastIndexOf(mark, end - 1)),
  );
  if (soft >= 0) end = soft + 1;
  return [text.slice(0, end), fit(context, text.slice(end), width)];
}

/** Wraps `text` onto at most `max` lines of `width`, the last one cut. */
function wrap(
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
  max: number,
) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const [index, word] of words.entries()) {
    const next = line ? `${line} ${word}` : word;
    if (!line || context.measureText(next).width <= width) {
      line = next;
      continue;
    }
    lines.push(line);
    line = word;
    if (lines.length === max - 1) {
      line = words.slice(index).join(" ");
      break;
    }
  }
  if (line) lines.push(line);
  return lines.map((part, index) =>
    index === lines.length - 1 ? fit(context, part, width) : part,
  );
}

function setSpacing(
  context: CanvasRenderingContext2D,
  letter: string,
  word = "0px",
) {
  const spaced = context as CanvasRenderingContext2D & {
    letterSpacing?: string;
    wordSpacing?: string;
  };
  if ("letterSpacing" in spaced) spaced.letterSpacing = letter;
  if ("wordSpacing" in spaced) spaced.wordSpacing = word;
}

function paint(
  context: CanvasRenderingContext2D,
  geometry: CarvedGeometry,
  palette: Palette,
  scale: number,
) {
  const shadeColor = (alpha: number) =>
    `rgba(${palette.shade.join(", ")}, ${alpha})`;
  const shadeRgba: Rgba = [...palette.shade, 1];
  // The text size (geometry.text): every text measure grows with it.
  const t = geometry.text ?? 1;
  const px = (value: number) => `${+(value * t).toFixed(3)}px`;

  /** A shadow cast by `shape` (never painting the shape itself). */
  const castShadow = (
    shape: Path2D,
    dx: number,
    dy: number,
    blur: number,
    color: string,
  ) => {
    context.save();
    context.shadowColor = color;
    context.shadowBlur = blur * scale;
    context.shadowOffsetX = (dx + OFFSCREEN) * scale;
    context.shadowOffsetY = dy * scale;
    context.translate(-OFFSCREEN, 0);
    context.fillStyle = "#000";
    context.fill(shape);
    context.restore();
  };
  const rounded = (rect: Rect, radius: number) => {
    const path = new Path2D();
    roundRect(path, rect, radius);
    return path;
  };
  /** An inset shadow inside `rect` (spread < 0 pulls it in). */
  const insetShadow = (
    rect: Rect,
    radius: number,
    dx: number,
    dy: number,
    blur: number,
    spread: number,
    color: string,
  ) => {
    context.save();
    context.clip(rounded(rect, radius));
    const frame = new Path2D();
    roundRect(frame, grow(rect, 4000), 0);
    roundRect(frame, grow(rect, -spread), radius - spread);
    context.shadowColor = color;
    context.shadowBlur = blur * scale;
    context.shadowOffsetX = dx * scale;
    context.shadowOffsetY = dy * scale;
    context.fillStyle = "#000";
    context.fill(frame, "evenodd");
    context.restore();
  };

  // ───── pockets ─────
  for (const pocket of geometry.pockets) {
    const shape = rounded(pocket, 20);
    const paint = palette.pockets.get(pocket.id);
    castShadow(shape, LX * 0.6, LY, 0, palette.lip);
    context.fillStyle = paint?.fill || palette.pocket;
    context.fill(shape);
    insetShadow(
      pocket,
      20,
      LX * 1.5,
      LY * 3,
      3,
      0,
      shadeColor(0.1 * palette.shadeA),
    );
    insetShadow(
      pocket,
      20,
      LX * 4,
      LY * 9,
      14,
      -4,
      shadeColor(0.12 * palette.shadeA),
    );
    context.save();
    context.clip(shape);
    context.lineWidth = 2;
    context.strokeStyle = shadeColor(0.07);
    context.stroke(shape);
    context.restore();

    context.font = `400 ${px(10)} ${palette.fonts.group}`;
    setSpacing(context, px(0.7));
    context.textBaseline = "middle";
    context.textAlign = "left";
    const name = pocket.label.toUpperCase();
    // Where its labelBox says (the viewer may have moved it off a channel).
    const nameX = pocket.labelBox.x + 6;
    context.fillStyle = palette.lip;
    const nameY = pocket.y + 9 + 3 * t + 7 * t;
    context.fillText(name, nameX, nameY + 1);
    context.fillStyle = paint?.name || palette.muted;
    context.fillText(name, nameX, nameY);
  }

  // ───── channels, cut short where a label or group name is stamped ─────
  context.save();
  const clear = new Path2D();
  roundRect(clear, grow({ x: 0, y: 0, w: 1, h: 1 }, 100_000), 0);
  for (const box of [
    ...geometry.labels,
    ...geometry.pockets.map((pocket) => pocket.labelBox),
  ])
    roundRect(clear, { x: box.x, y: box.y + 1, w: box.w, h: box.h - 2 }, 5);
  context.clip(clear, "evenodd");
  context.lineCap = "round";
  context.lineJoin = "round";
  const strong = palette.strong;
  const { length: tipLength, half: tipHalf } = tipSize(strong);
  // Each stroke stops at its head's base, as on the page.
  const trims = channelTrims(strong);
  const shaftsBy = (by: number) =>
    geometry.grooves.map((groove) => new Path2D(shaftPath(groove.d, by)));
  const stroke = (
    target: CanvasRenderingContext2D,
    color: string,
    width: number,
    dx: number,
    dy: number,
    shafts: Path2D[],
  ) => {
    target.save();
    target.translate(dx, dy);
    target.strokeStyle = color;
    target.lineWidth = width;
    target.lineCap = "round";
    target.lineJoin = "round";
    geometry.grooves.forEach((groove, at) => {
      target.setLineDash(groove.dashed ? [2, 7] : []);
      target.stroke(shafts[at]!);
    });
    target.restore();
  };
  stroke(
    context,
    palette.grooveHi,
    strong ? 2 : 1.6,
    0.9,
    1.7,
    shaftsBy(trims.lip),
  );
  stroke(
    context,
    palette.grooveFloor,
    strong ? 5 : 4,
    0,
    0,
    shaftsBy(trims.floor),
  );
  // The line and its head in one ink, laid down together at the line's
  // alpha (as the page does in one layer), so the head never doubles over
  // the line's end.
  const ink = parseColor(palette.groove);
  const layer = ink && ink[3] < 1 ? document.createElement("canvas") : null;
  const lines = layer?.getContext("2d") ?? null;
  const target = lines ?? context;
  if (layer && lines) {
    layer.width = context.canvas.width;
    layer.height = context.canvas.height;
    lines.setTransform(context.getTransform());
  }
  const color =
    lines && ink ? css([ink[0], ink[1], ink[2], 1]) : palette.groove;
  stroke(target, color, strong ? 1.75 : 1.3, -0.5, -0.9, shaftsBy(trims.line));
  target.setLineDash([]);
  target.fillStyle = color;
  for (const { tip } of geometry.grooves) {
    target.save();
    target.translate(tip.x, tip.y);
    target.rotate((tip.angle * Math.PI) / 180);
    target.beginPath();
    target.moveTo(0, 0);
    target.lineTo(-tipLength, -tipHalf);
    target.lineTo(-tipLength, tipHalf);
    target.closePath();
    target.fill();
    target.restore();
  }
  if (layer && lines && ink) {
    context.save();
    context.resetTransform();
    context.globalAlpha = ink[3];
    context.drawImage(layer, 0, 0);
    context.restore();
  }
  context.restore();

  // ───── connection labels ─────
  context.font = `400 ${px(9.5)} ${palette.fonts.label}`;
  setSpacing(context, px(-0.095), px(-2.85));
  context.textAlign = "center";
  context.textBaseline = "middle";
  for (const label of geometry.labels) {
    const x = label.x + label.w / 2;
    const y = label.y + (2 + 6.5) * t;
    context.fillStyle = palette.lip;
    context.fillText(label.text, x, y + 1);
    context.fillStyle = palette.label;
    context.fillText(label.text, x, y);
  }

  // ───── keys ─────
  for (const tile of geometry.tiles) {
    const radius = tile.round ? tile.w / 2 : 10;
    const tone = palette.tones[tile.tone] ?? palette.tones.toneNeutral!;
    const bottom = parseColor(tone.bot) ?? [243, 237, 251, 1];
    const side = tone.side || css(mix(bottom, shadeRgba, 0.13));
    const body = rounded(tile, radius);

    castShadow(
      rounded(grow(tile, -4), radius - 4),
      LX * 9,
      LY * 13,
      18,
      shadeColor(0.17 * palette.shadeA),
    );
    castShadow(body, LX * 2, LY * 3, 5, shadeColor(0.12 * palette.shadeA));
    castShadow(body, LX * 0.6, LY, 1, shadeColor(0.2 * palette.shadeA));
    // The key's side, below it, ringed like the key.
    context.fillStyle = palette.edge;
    context.fill(rounded(grow(shift(tile, 0, 2.5), 1), radius + 1));
    context.fillStyle = side;
    context.fill(rounded(shift(tile, 0, 2.5), radius));
    context.fillStyle = palette.edge;
    context.fill(rounded(grow(tile, 1), radius + 1));
    const gradient = context.createLinearGradient(
      0,
      tile.y,
      0,
      tile.y + tile.h,
    );
    gradient.addColorStop(0, tone.top);
    gradient.addColorStop(1, tone.bot);
    context.fillStyle = gradient;
    context.fill(body);
    insetShadow(tile, radius, -LX * 0.7, -LY * 0.9, 0, 0, palette.lip);
    insetShadow(tile, radius, LX * 1.5, LY * 2.5, 0, 0, shadeColor(0.045));

    // Its name and file, centred as a column with a 4px gap.
    const padding = (tile.round ? 8 : 12) * t;
    // A circle's one long word ("Application") runs into its padding on
    // the page rather than being cut; so here.
    const room = tile.round ? tile.w - 4 : tile.w - padding * 2;
    context.font = `600 ${px(12.5)} ${palette.fonts.title}`;
    setSpacing(context, px(-0.125));
    const titleLines =
      tile.wrap || tile.round
        ? wrap(context, tile.title, room, tile.round ? 4 : 3)
        : [fit(context, tile.title, room)];
    const titleHeight = titleLines.length * 14.4 * t;
    context.font = `400 ${px(9.5)} ${palette.fonts.file}`;
    setSpacing(context, px(-0.095));
    const fileLines = !tile.file
      ? []
      : tile.fileWrap
        ? splitFile(context, tile.file, room)
        : [fit(context, tile.file, room)];
    const fileHeight = fileLines.length * 13 * t;
    const total = titleHeight + (tile.file ? 4 * t + fileHeight : 0);
    let y = tile.y + (tile.h - total) / 2;
    const x = tile.round ? tile.x + tile.w / 2 : tile.x + padding;
    context.textAlign = tile.round ? "center" : "left";
    context.textBaseline = "middle";
    context.font = `600 ${px(12.5)} ${palette.fonts.title}`;
    setSpacing(context, px(-0.125));
    context.fillStyle = palette.ink;
    for (const line of titleLines) {
      context.fillText(line, x, y + 7.2 * t);
      y += 14.4 * t;
    }
    if (fileLines.length) {
      y += 4 * t;
      context.font = `400 ${px(9.5)} ${palette.fonts.file}`;
      setSpacing(context, px(-0.095));
      context.fillStyle = tone.file || palette.muted;
      for (const line of fileLines) {
        context.fillText(line, x, y + 6.5 * t);
        y += 13 * t;
      }
    }
  }
}

/**
 * The carved diagram the page shows in `canvasElement` (a
 * [data-diagram-canvas]), as a drawing for exportDiagramPng, with the slab
 * colour behind it. Null when the element is not a carved canvas.
 */
export function carvedDrawing(
  canvasElement: Element | null,
): (PngDrawing & { background: string }) | null {
  const geometry = carvedGeometryOf(canvasElement);
  if (!geometry || !canvasElement) return null;
  const palette = readPalette(canvasElement);
  const { width, height } = canvasSize(geometry);
  return {
    width,
    height,
    background: palette.slab,
    draw(context, scale) {
      context.save();
      context.translate(
        CANVAS_PAD - geometry.bounds.x0,
        CANVAS_PAD - geometry.bounds.y0,
      );
      paint(context, geometry, palette, scale);
      context.restore();
    },
  };
}
