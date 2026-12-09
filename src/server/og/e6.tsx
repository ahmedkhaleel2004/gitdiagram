import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CSSProperties, ReactNode } from "react";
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

/** A shortened label, cut at a word where it can be. */
export function truncate(text: string, maxLength: number): string {
  const value = text.replace(/\s+/gu, " ").trim();
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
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
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          padding,
          borderRadius: 28,
          backgroundColor: E6.slab,
          backgroundImage: `radial-gradient(900px 520px at 24% 0%, ${E6.slabHi}, rgba(248, 242, 255, 0) 70%), linear-gradient(180deg, ${E6.slab}, ${E6.slabLo})`,
          boxShadow: [
            `inset 0 1.5px 0 ${E6.lip}`,
            `0 0 0 1px ${E6.edge}`,
            `0 6px 0 0 ${E6.slabSide}`,
            `0 6px 0 1px ${E6.edge}`,
            `0 9px 4px ${shade(0.1)}`,
          ].join(", "),
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** The faces of GitDiagram's mark, painted back to front. */
const MARK_FACES = [
  ["32,4 56.25,18 32,32 7.75,18", "#d2a4fe"],
  ["7.75,18 32,32 32,60 7.75,46", "#a060f1"],
  ["32,32 56.25,18 56.25,46 32,60", "#6e22c9"],
  ["19.88,25 32,18 32,32 19.88,39", "#d6bdf7"],
  ["44.12,25 32,18 32,32 44.12,39", "#f0e4ff"],
  ["32,46 19.88,39 32,32 44.12,39", "#ffffff"],
] as const;

/**
 * GitDiagram's mark: a purple block with its front corner cut away, lit
 * inside. The drawing is src/components/e6/brand-mark.tsx.
 */
function BrandMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="2 2 60 60">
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
      <path
        d="M7.75 18 32 4l24.25 14"
        fill="none"
        stroke="#ffffff"
        strokeOpacity=".75"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <polygon
        points="32,4 56.25,18 56.25,46 32,60 7.75,46 7.75,18"
        fill="none"
        stroke="rgba(76, 29, 149, 0.5)"
        strokeWidth="1.8"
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

/** A lit LED: a purple bead with a soft glow. */
function Led({ size = 9 }: { size?: number }) {
  return (
    <div
      style={{
        display: "flex",
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: 999,
        backgroundColor: E6.ledOn,
        boxShadow: `0 0 0 1.5px rgba(126, 34, 206, 0.22), 0 0 ${size}px rgba(168, 85, 247, 0.7)`,
      }}
    />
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
    <div
      style={{
        display: "flex",
        alignItems: "center",
        height: Math.round(size * 2.4),
        padding: `0 ${Math.round(size * 1.05)}px`,
        borderRadius: Math.round(size * 0.6),
        backgroundImage: `linear-gradient(180deg, ${E6.keyTop}, ${E6.key} 72%)`,
        boxShadow: [
          "inset 0 1px 0 rgba(255, 255, 255, 0.55)",
          `0 0 0 1px ${E6.keyRim}`,
          `0 3px 0 0 ${E6.keySide}`,
          `0 3px 0 1px ${E6.keyRim}`,
          "0 8px 14px -4px rgba(70, 22, 140, 0.35)",
        ].join(", "),
        fontSize: size,
        fontWeight: 700,
        letterSpacing: "-0.005em",
        color: E6.keyInk,
      }}
    >
      {children}
    </div>
  );
}

/** A recessed area milled into the slab. */
export const pocketStyle: CSSProperties = {
  backgroundColor: E6.pocket,
  boxShadow: [
    `inset 0.5px 3px 3px ${shade(0.1)}`,
    `inset 1.5px 9px 14px -4px ${shade(0.12)}`,
    `inset 0 0 0 1px ${shade(0.07)}`,
    `0 1px 0 ${E6.lip}`,
  ].join(", "),
};

/** A part raised from the slab, in its tone's two lights. */
export function tileStyle(top: string, bottom: string): CSSProperties {
  return {
    backgroundImage: `linear-gradient(180deg, ${top}, ${bottom})`,
    boxShadow: [
      `inset 0 1px 0 ${E6.lip}`,
      `0 0 0 1px ${E6.edge}`,
      `0 2.5px 0 0 ${shade(0.13)}`,
      `0 2.5px 0 1px ${E6.edge}`,
      `0 5px 6px -2px ${shade(0.16)}`,
    ].join(", "),
  };
}
