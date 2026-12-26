import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CSSProperties, ReactNode } from "react";

import {
  MARK_FACES,
  MARK_OUTLINE,
  MARK_RIM,
  MARK_SHINE,
} from "~/components/e6/brand-mark-drawing";
import { cloudflareContext } from "~/server/cloudflare-context";

// The pictures GitDiagram draws without a browser (Satori): social cards and
// the README picture of a diagram. They wear the site's E6 look: one lit
// lavender slab on a lavender table, parts raised from it as keys, groups
// milled into it as pockets, Archivo for words and Martian Mono for labels.
// The colours are the light-mode --e6-* tokens in src/styles/globals.css.

export const E6 = {
  table: "#e3d2f8",
  slabHi: "#f8f2ff",
  slab: "#f3e9fe",
  slabLo: "#efe4fd",
  slabSide: "#d5c4ea",
  pocket: "#ebe0fa",
  well: "#e8dcf8",
  tileTop: "#fdfbff",
  tileBot: "#f3edfb",
  ink: "#16101e",
  ink2: "#463d53",
  muted: "#7b6f8a",
  faint: "#a597b6",
  edge: "rgba(58, 26, 100, 0.14)",
  lip: "rgba(255, 255, 255, 0.95)",
  key: "#c084fc",
  keyTop: "#d6b0fe",
  keyInk: "#12081d",
  keySide: "#a670ec",
  keyRim: "rgba(91, 33, 182, 0.42)",
  accent: "#7e22ce",
  ledOn: "#a855f7",
} as const;

const shade = (alpha: number) => `rgba(52, 22, 94, ${alpha})`;

const SANS = "Archivo";
export const MONO = "Martian Mono";

/* Static cuts of the site's variable fonts (Satori reads no variation axes):
   Archivo at its body weight, at 600 for parts, and at 640 with the 108
   width for display type (registered as 700); Martian Mono for labels. All
   subset to Latin. */
const FONT_FILES = [
  { file: "Archivo-Regular.ttf", name: SANS, weight: 400 },
  { file: "Archivo-SemiBold.ttf", name: SANS, weight: 600 },
  { file: "Archivo-Display.ttf", name: SANS, weight: 700 },
  { file: "MartianMono-Regular.ttf", name: MONO, weight: 400 },
] as const;

/**
 * One font file from public/og-fonts. A Worker has no filesystem, so on
 * Cloudflare it comes from the static assets (scripts/cf-build.sh gives the
 * server Worker its own copy of /og-fonts).
 */
async function readFont(file: string): Promise<Buffer> {
  const assets = cloudflareContext()?.env.ASSETS;
  if (assets) {
    const response = await assets.fetch(
      `https://assets.local/og-fonts/${file}`,
    );
    if (!response.ok) throw new Error(`Font ${file}: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
  return readFile(path.join(process.cwd(), "public/og-fonts", file));
}

type PictureFont = {
  name: (typeof FONT_FILES)[number]["name"];
  data: Buffer;
  weight: (typeof FONT_FILES)[number]["weight"];
  style: "normal";
};
let pictureFonts: PictureFont[] | null = null;

/**
 * The fonts every picture is drawn with, read once per instance. Only the
 * finished result is shared: on Workers a request cannot wait on a promise
 * another request started.
 */
export async function getPictureFonts(): Promise<PictureFont[]> {
  pictureFonts ??= await Promise.all(
    FONT_FILES.map(async ({ file, name, weight }) => ({
      name,
      data: await readFont(file),
      weight,
      style: "normal" as const,
    })),
  );
  return pictureFonts;
}

/**
 * Whether Satori can draw `text`. Arabic it cannot: its font engine refuses
 * the letter-joining tables of the font it fetches for it ("substFormat: 3 is
 * not yet supported") and the whole picture fails. Every other script draws.
 */
export function canDrawText(text: string): boolean {
  return !/\p{Script=Arabic}/u.test(text);
}

/** A shortened label, cut at a word where it can be. */
export function truncate(text: string, maxLength: number): string {
  const value = text.replace(/\s+/gu, " ").trim();
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/*
 * No box-shadows. Satori turns each one into a mask the size of the whole
 * picture plus a blur filter, and resvg then paints every one of them: a
 * README picture carried over 200, which cost a second of CPU in Node and
 * well over the 30 s limit on Workers. The same light is built here from
 * plain fills instead (a rim, a side below, a soft contact band, gradients
 * for lips and recesses), drawn just outside each face with negative margins
 * so the layout is the one the shadows had.
 */

/** A style without its unset properties (Satori fails on an undefined). */
const defined = (style: CSSProperties): CSSProperties =>
  Object.fromEntries(
    Object.entries(style).filter(([, value]) => value !== undefined),
  );

/** A one-pixel lip of light along the top of a face (a gradient layer). */
const lip = (color: string, width: number) =>
  `linear-gradient(180deg, ${color} 0px, ${color} ${width}px, rgba(255, 255, 255, 0) ${width}px)`;

/**
 * A raised face: `rim` around it, `side` showing below it, and a softer
 * `contact` band under that, each a plain rounded fill.
 */
function Raised({
  radius,
  rim,
  side,
  sideDepth,
  contact,
  contactDepth,
  face,
  style,
  children,
}: {
  radius: number;
  rim: string;
  side: string;
  sideDepth: number;
  contact: string;
  contactDepth: number;
  face: CSSProperties;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const outset = (bottom: number): CSSProperties => ({
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    flexGrow: 1,
    margin: `-1px -1px -${bottom}px`,
    padding: `1px 1px ${bottom}px`,
  });
  return (
    <div
      style={defined({
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        ...style,
      })}
    >
      <div
        style={{
          ...outset(contactDepth),
          margin: `0 0 -${contactDepth}px`,
          padding: `0 0 ${contactDepth}px`,
          borderRadius: radius + 2,
          backgroundColor: contact,
        }}
      >
        <div
          style={{
            ...outset(sideDepth + 1),
            borderRadius: radius + 1,
            backgroundColor: rim,
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "stretch",
              flexGrow: 1,
              margin: `0 0 -${sideDepth}px`,
              padding: `0 0 ${sideDepth}px`,
              borderRadius: radius,
              backgroundColor: side,
            }}
          >
            <div
              style={defined({
                display: "flex",
                flexGrow: 1,
                borderRadius: radius,
                ...face,
              })}
            >
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The lavender table and the lit slab standing on it. */
export function Slab({
  children,
  padding,
}: {
  children: ReactNode;
  padding: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        width: "100%",
        height: "100%",
        padding: "22px 22px 30px",
        background: E6.table,
        fontFamily: SANS,
        color: E6.ink,
      }}
    >
      <Raised
        radius={28}
        rim={E6.edge}
        side={E6.slabSide}
        sideDepth={6}
        contact={shade(0.07)}
        contactDepth={4}
        style={{ width: "100%", height: "100%" }}
        face={{
          flexDirection: "column",
          padding,
          backgroundColor: E6.slab,
          backgroundImage: `${lip(E6.lip, 1.5)}, radial-gradient(900px 520px at 24% 0%, ${E6.slabHi}, rgba(248, 242, 255, 0) 70%), linear-gradient(180deg, ${E6.slab}, ${E6.slabLo})`,
        }}
      >
        {children}
      </Raised>
    </div>
  );
}

/**
 * GitDiagram's mark: a purple block with its front corner cut away, lit
 * inside, on a light card (so its outline is the ink one).
 */
function BrandMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="2 2 60 60">
      <defs>
        <clipPath id="gd-mark">
          <path d={MARK_OUTLINE} />
        </clipPath>
      </defs>
      <g clipPath="url(#gd-mark)">
        {MARK_FACES.map(([points, fill]) => (
          <polygon
            key={points}
            points={points}
            fill={fill}
            stroke={fill}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        ))}
        {MARK_SHINE.map(([d, width, opacity]) => (
          <path
            key={d}
            d={d}
            fill="none"
            stroke="#ffffff"
            strokeOpacity={opacity}
            strokeWidth={width}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </g>
      <path
        d={MARK_OUTLINE}
        fill="none"
        stroke={MARK_RIM.light}
        strokeWidth={MARK_RIM.width}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The mark and the name, as in the site's header. */
export function Wordmark({ size }: { size: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <BrandMark size={Math.round(size * 1.45)} />
      <div
        style={{
          display: "flex",
          marginLeft: Math.round(size * 0.5),
          fontSize: size,
          fontWeight: 700,
          letterSpacing: "-0.02em",
          color: E6.ink,
        }}
      >
        GitDiagram
      </div>
    </div>
  );
}

/** A lit LED: a purple bead with a soft glow (a radial halo, not a blur). */
function Led({ size = 9 }: { size?: number }) {
  const halo = size;
  return (
    <div
      style={{
        display: "flex",
        flexShrink: 0,
        width: size,
        height: size,
        position: "relative",
      }}
    >
      <div
        style={{
          display: "flex",
          position: "absolute",
          left: -halo,
          top: -halo,
          width: size + halo * 2,
          height: size + halo * 2,
          borderRadius: 999,
          backgroundImage:
            "radial-gradient(circle, rgba(168, 85, 247, 0.55) 0%, rgba(168, 85, 247, 0.22) 38%, rgba(168, 85, 247, 0) 70%)",
        }}
      />
      <div
        style={{
          display: "flex",
          position: "absolute",
          left: -1.5,
          top: -1.5,
          width: size + 3,
          height: size + 3,
          borderRadius: 999,
          backgroundColor: "rgba(126, 34, 206, 0.22)",
        }}
      />
      <div
        style={{
          display: "flex",
          position: "absolute",
          left: 0,
          top: 0,
          width: size,
          height: size,
          borderRadius: 999,
          backgroundColor: E6.ledOn,
        }}
      />
    </div>
  );
}

/** The engraved mono label above a title, with its LED lit. */
export function Kicker({
  children,
  size = 14,
  style,
}: {
  children: ReactNode;
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", ...style }}>
      <Led size={Math.round(size * 0.62)} />
      <div
        style={{
          display: "flex",
          marginLeft: Math.round(size * 0.8),
          fontFamily: MONO,
          fontSize: size,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          color: E6.muted,
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** The purple key, as on the site's main buttons. */
export function PurpleKey({
  children,
  size = 20,
}: {
  children: ReactNode;
  size?: number;
}) {
  return (
    <Raised
      radius={Math.round(size * 0.6)}
      rim={E6.keyRim}
      side={E6.keySide}
      sideDepth={3}
      contact="rgba(70, 22, 140, 0.16)"
      contactDepth={3}
      face={{
        alignItems: "center",
        height: Math.round(size * 2.4),
        padding: `0 ${Math.round(size * 1.05)}px`,
        backgroundColor: E6.key,
        backgroundImage: `${lip("rgba(255, 255, 255, 0.55)", 1)}, linear-gradient(180deg, ${E6.keyTop}, ${E6.key} 72%)`,
        fontSize: size,
        fontWeight: 700,
        letterSpacing: "-0.005em",
        color: E6.keyInk,
      }}
    >
      {children}
    </Raised>
  );
}

/**
 * A recessed area milled into the slab: a faint rim, a shade that falls
 * from its top edge, and the slab's lit lip just below it.
 */
export function Pocket({
  radius,
  style,
  children,
}: {
  radius: number;
  style: CSSProperties;
  children?: ReactNode;
}) {
  const { width, height, flex, flexShrink, ...inner } = style;
  const fill: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    flexGrow: 1,
  };
  return (
    <div
      style={defined({ ...fill, flexGrow: 0, width, height, flex, flexShrink })}
    >
      <div
        style={{
          ...fill,
          margin: "0 0 -2px",
          padding: "0 0 2px",
          borderRadius: radius + 1,
          backgroundColor: "rgba(255, 255, 255, 0.7)",
        }}
      >
        <div
          style={{
            ...fill,
            margin: "-1px -1px 0",
            padding: 1,
            borderRadius: radius + 1,
            backgroundColor: shade(0.08),
          }}
        >
          <div
            style={{
              display: "flex",
              flexGrow: 1,
              borderRadius: radius,
              backgroundColor: E6.pocket,
              // The recess's shade: deepest under its top edge, a little
              // along its sides.
              backgroundImage: `linear-gradient(180deg, ${shade(0.15)} 0px, ${shade(0.08)} 4px, ${shade(0.03)} 10px, ${shade(0)} 16px), linear-gradient(90deg, ${shade(0.05)} 0%, ${shade(0)} 3%, ${shade(0)} 97%, ${shade(0.03)} 100%)`,
              ...inner,
            }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A part raised from the slab, in its tone's two lights. */
export function Tile({
  top,
  bottom,
  radius,
  style,
  children,
}: {
  top: string;
  bottom: string;
  radius: number;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const { width, height, flex, flexShrink, ...face } = style ?? {};
  return (
    <Raised
      radius={radius}
      rim={E6.edge}
      side={shade(0.13)}
      sideDepth={2.5}
      contact={shade(0.06)}
      contactDepth={2.5}
      style={{ width, flex, flexShrink }}
      face={{
        height,
        backgroundColor: bottom,
        backgroundImage: `${lip(E6.lip, 1)}, linear-gradient(180deg, ${top}, ${bottom})`,
        ...face,
      }}
    >
      {children}
    </Raised>
  );
}
