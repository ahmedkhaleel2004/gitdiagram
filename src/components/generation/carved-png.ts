import {
  CANVAS_PAD,
  canvasSize,
  carvedGeometryOf,
} from "~/components/mermaid-diagram-carved";
import type { PngDrawing } from "~/features/diagram/export";
import type { PngPicture } from "~/features/diagram/png-paint";
import {
  css,
  paintCarving,
  parseColor,
  type FontFaceSource,
  type Palette,
} from "./carved-paint";
import type { PaintAnswer, PaintRequest } from "./carved-png.worker";

/*
 * The diagram on the page as a PNG: read here, in the page's current colours
 * and fonts, and painted by carved-paint.ts in a worker. Painting tens of
 * megapixels on the page's own thread froze it for seconds.
 */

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

const familiesOf = (list: string) =>
  list.split(",").map((name) => name.trim().replace(/^["']|["']$/g, ""));

/** The page's @font-face rules for `lists` (CSS font-family values). */
function fontFaces(lists: string[]): FontFaceSource[] {
  const wanted = new Set(lists.flatMap(familiesOf));
  const faces: FontFaceSource[] = [];
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // Another origin's stylesheet (an extension's): none of the page's.
      continue;
    }
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      // A face of the device's own (next/font's "Archivo Fallback") stands in
      // while a font loads. The worker waits for the font itself.
      if (!rule.style.getPropertyValue("src").includes("url(")) continue;
      const value = (name: string) => rule.style.getPropertyValue(name).trim();
      const family = familiesOf(value("font-family"))[0]!;
      if (!wanted.has(family)) continue;
      const base = sheet.href ?? document.baseURI;
      const descriptors = Object.fromEntries(
        (
          [
            ["style", "font-style"],
            ["weight", "font-weight"],
            ["stretch", "font-stretch"],
            ["unicodeRange", "unicode-range"],
            ["ascentOverride", "ascent-override"],
            ["descentOverride", "descent-override"],
            ["lineGapOverride", "line-gap-override"],
            ["sizeAdjust", "size-adjust"],
          ] as const
        ).flatMap(([key, name]) => (value(name) ? [[key, value(name)]] : [])),
      );
      faces.push({
        family,
        // A worker resolves a relative address against its own.
        source: value("src").replace(
          /url\(\s*["']?([^"')]+)["']?\s*\)/g,
          (_, path: string) => `url("${new URL(path, base).href}")`,
        ),
        descriptors,
      });
    }
  }
  return faces;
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
  const fonts = {
    title: font("a > b, div > b", sans),
    file: font("small", mono),
    label: font("svg ~ span", mono),
    group: font("span", mono),
  };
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
    fonts,
    faces: fontFaces(Object.values(fonts)),
    strong: Boolean(strongPlane),
  };
}

/** Paints one PNG in a worker of its own, which goes when it is done. */
function paintInWorker(request: PaintRequest): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./carved-png.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = ({ data }: MessageEvent<PaintAnswer>) => {
      worker.terminate();
      if (data.png) resolve(data.png);
      else reject(new Error(data.error));
    };
    worker.onerror = (event) => {
      // Handled here: it is not an unhandled error of the page.
      event.preventDefault();
      worker.terminate();
      reject(new Error(event.message || "The PNG worker did not start."));
    };
    worker.postMessage(request);
  });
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
  const origin = {
    x: CANVAS_PAD - geometry.bounds.x0,
    y: CANVAS_PAD - geometry.bounds.y0,
  };
  return {
    width,
    height,
    background: palette.slab,
    draw: (context, scale) =>
      paintCarving(context, geometry, palette, scale, origin),
    ...(typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined"
      ? {
          paintApart: (picture: PngPicture) =>
            paintInWorker({ geometry, palette, origin, picture }),
        }
      : {}),
  };
}
