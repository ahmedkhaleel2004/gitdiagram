import { ImageResponse } from "next/og";
import type { ReactNode } from "react";

import { CardDiagramDrawing, type CardDiagram } from "~/server/og/card-diagram";
import {
  E6,
  MONO,
  PurpleKey,
  Tile,
  Wordmark,
  getPictureFonts,
} from "~/server/og/e6";
import { fitName, textEms } from "~/server/og/name-fit";

// The share cards chat apps and social sites unfurl (1200 by 630, shown
// about 400 to 550 across): the whole frame used, big type in full-strength
// ink, and on a repository's card its real diagram. Plain fills only, as
// every picture here (e6.tsx says why).

const SIZE = { width: 1200, height: 630 } as const;

const SOCIAL_IMAGE_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
  "CDN-Cache-Control": "public, max-age=86400, stale-while-revalidate=86400",
  "Vercel-CDN-Cache-Control":
    "public, max-age=86400, stale-while-revalidate=86400",
} as const;

/** The card's own light: the slab's lavender, a little brighter at the
 *  top. One straight gradient, so a piece of it can be laid exactly over
 *  the card anywhere (DiagramWell's covers). */
const LIGHT_TOP = [248, 241, 255] as const;
const LIGHT_BOTTOM = [239, 228, 253] as const;

/** The card's colour at height `y`. */
function lightAt(y: number) {
  const t = Math.max(0, Math.min(1, y / SIZE.height));
  const [r, g, b] = LIGHT_TOP.map((top, index) =>
    Math.round(top + (LIGHT_BOTTOM[index]! - top) * t),
  );
  return `rgb(${r}, ${g}, ${b})`;
}

/** The card's light from `top` to `bottom`, for a piece that spans them. */
const lightBetween = (top: number, bottom: number) =>
  `linear-gradient(180deg, ${lightAt(top)}, ${lightAt(bottom)})`;

const SIDE = 64;
const TOP = 52;
const BOTTOM = 50;
/** The repository name's tracking (ems), as the site's display type. */
const NAME_TRACKING = -0.035;

/** Where the diagram's well starts, and its margin above and below. */
const WELL_X = 612;
const WELL_Y = 24;
/** The diagram's room inside the well (it runs off the card's right edge). */
export const CARD_DIAGRAM_ROOM = {
  width: SIZE.width - WELL_X,
  height: SIZE.height - WELL_Y * 2,
} as const;

const shade = (alpha: number) => `rgba(52, 22, 94, ${alpha})`;

type RepoCardData = {
  username: string;
  repo: string;
  stargazerCount: number | null;
  /** The repository's diagram, drawn on the right; null draws words only. */
  diagram?: CardDiagram | null;
  // Facts the stored diagram doesn't keep: older callers pass them empty.
  defaultBranch?: string | null;
  language?: string | null;
  isPrivate?: boolean | null;
};

function formatStarCount(value: number) {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/u, "")}m`;
  }

  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/u, "")}k`;
  }

  return `${value}`;
}

function Star({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      <path
        d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"
        fill={E6.key}
        stroke={E6.accent}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A raised key holding one fact, as the site's quiet keys. */
function FactKey({ children }: { children: ReactNode }) {
  return (
    <Tile
      top={E6.tileTop}
      bottom={E6.tileBot}
      radius={16}
      style={{
        alignItems: "center",
        height: 60,
        padding: "0 22px",
        gap: 10,
        fontSize: 27,
        fontWeight: 600,
        letterSpacing: "-0.01em",
        color: E6.ink,
      }}
    >
      {children}
    </Tile>
  );
}

/** The owner and the repository's name, as big as `width` allows. */
function RepoName({
  owner,
  repo,
  width,
  maxSize,
  height,
}: {
  owner: string;
  repo: string;
  width: number;
  maxSize: number;
  /** The most room the name may take, top to bottom. */
  height: number;
}) {
  const ownerFit = fitName(`${owner} /`, {
    width,
    max: Math.round(maxSize * 0.4),
    min: 26,
    maxLines: 1,
    face: "regular",
    tracking: -0.02,
  });
  const ownerHeight = ownerFit.size * 1.2 + 10;
  // A long name breaks into readable pieces; never more lines than fit.
  const name = fitName(repo, {
    width,
    max: maxSize,
    min: 40,
    oneLineMin: Math.round(maxSize * 0.62),
    maxLines: Math.max(1, Math.min(3, Math.floor((height - ownerHeight) / 44))),
    face: "display",
    tracking: NAME_TRACKING,
  });
  const lineHeight = 1.04;
  const shrink = Math.min(
    1,
    (height - ownerHeight) / (name.lines.length * name.size * lineHeight),
  );
  const size = Math.floor(name.size * shrink);
  const ownerText = ownerFit.lines[0]!;
  const slash = ownerText.endsWith(" /");

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div
        style={{
          display: "flex",
          fontSize: ownerFit.size,
          lineHeight: 1.2,
          letterSpacing: "-0.02em",
          color: E6.ink2,
          whiteSpace: "nowrap",
        }}
      >
        {slash ? ownerText.slice(0, -2) : ownerText}
        {slash && (
          <span style={{ color: E6.faint, marginLeft: "0.25em" }}>/</span>
        )}
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: 10,
          fontSize: size,
          fontWeight: 700,
          lineHeight,
          letterSpacing: `${NAME_TRACKING}em`,
          color: E6.ink,
        }}
      >
        {name.lines.map((line, index) => (
          <div key={index} style={{ display: "flex", whiteSpace: "nowrap" }}>
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

const WELL_RADIUS = 30;
const WELL_HEIGHT = SIZE.height - WELL_Y * 2;
/** Its width as drawn: past the card's right edge, so that side is open. */
const WELL_WIDTH = SIZE.width - WELL_X + WELL_RADIUS + 10;

/**
 * The diagram's well, milled into the card and running off its right edge,
 * with the diagram in it. Nothing is clipped: Satori clips by masking every
 * element inside, which cost six times the rest of the card. The diagram is
 * drawn whole instead, then the card's own light is laid back over
 * whatever runs past the well (the card left of it, strips above and below,
 * its two rounded corners), and the well's rim last.
 */
function DiagramWell({ diagram }: { diagram: CardDiagram }) {
  const bottom = WELL_Y + WELL_HEIGHT;
  const r = WELL_RADIUS;
  const cover = (left: number, top: number, width: number, height: number) => (
    <div
      style={{
        position: "absolute",
        left,
        top,
        width,
        height,
        backgroundColor: lightAt(top + height / 2),
        backgroundImage: lightBetween(top, top + height),
      }}
    />
  );
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: WELL_X,
          top: WELL_Y,
          width: WELL_WIDTH,
          height: WELL_HEIGHT,
          borderRadius: r,
          backgroundColor: E6.pocket,
          // The recess: shade falling from its top edge and its left.
          backgroundImage: `linear-gradient(180deg, ${shade(0.12)} 0px, ${shade(0.05)} 6px, ${shade(0)} 18px), linear-gradient(90deg, ${shade(0.06)} 0px, ${shade(0)} 14px)`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: WELL_X,
          top: WELL_Y,
          display: "flex",
        }}
      >
        <CardDiagramDrawing
          diagram={diagram}
          width={CARD_DIAGRAM_ROOM.width}
          height={CARD_DIAGRAM_ROOM.height}
          surface={E6.pocket}
        />
      </div>
      {cover(0, 0, WELL_X, SIZE.height)}
      <svg
        width={WELL_WIDTH}
        height={WELL_HEIGHT + 3}
        viewBox={`0 0 ${WELL_WIDTH} ${WELL_HEIGHT + 3}`}
        style={{ position: "absolute", left: WELL_X, top: WELL_Y }}
      >
        {/* The card's light in the rounded corners. */}
        <path
          d={`M0,0 L${r},0 A${r},${r} 0 0 0 0,${r} Z`}
          fill={lightAt(WELL_Y + r / 3)}
        />
        <path
          d={`M0,${WELL_HEIGHT - r} A${r},${r} 0 0 0 ${r},${WELL_HEIGHT} L0,${WELL_HEIGHT} Z`}
          fill={lightAt(bottom - r / 3)}
        />
        {/* Its rim, and the card's lit lip just below it. */}
        <path
          d={`M0.75,${WELL_HEIGHT - r} A${r - 0.75},${r - 0.75} 0 0 0 ${r},${WELL_HEIGHT + 0.75} L${WELL_WIDTH},${WELL_HEIGHT + 0.75}`}
          fill="none"
          stroke="rgba(255, 255, 255, 0.8)"
          strokeWidth={1.5}
        />
        <rect
          x={0.5}
          y={0.5}
          width={WELL_WIDTH - 1}
          height={WELL_HEIGHT - 1}
          rx={r - 0.5}
          fill="none"
          stroke={shade(0.1)}
          strokeWidth={1}
        />
      </svg>
      {cover(WELL_X, 0, SIZE.width - WELL_X, WELL_Y)}
      {cover(WELL_X, bottom, SIZE.width - WELL_X, SIZE.height - bottom)}
    </>
  );
}

function RepoCard(data: RepoCardData) {
  const diagram = data.diagram ?? null;
  const columnWidth = diagram ? WELL_X - SIDE - 44 : SIZE.width - SIDE * 2;
  // Diagrams stored before stars were recorded have none (not even null);
  // a repository nobody has starred yet shows no count rather than "0".
  const stars =
    typeof data.stargazerCount === "number" && data.stargazerCount > 0
      ? `${formatStarCount(data.stargazerCount)} stars`
      : null;
  const site = "gitdiagram.com";
  // The address sits beside the stars when there is room, else under them.
  const footInline =
    !stars ||
    textEms(stars, "regular") * 27 + 120 + textEms(site, "regular") * 26 <=
      columnWidth;

  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        width: "100%",
        height: "100%",
        backgroundColor: lightAt(SIZE.height / 2),
        backgroundImage: lightBetween(0, SIZE.height),
        fontFamily: "Archivo",
        color: E6.ink,
      }}
    >
      {diagram && <DiagramWell diagram={diagram} />}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: columnWidth + SIDE,
          height: "100%",
          padding: `${TOP}px 0 ${BOTTOM}px ${SIDE}px`,
        }}
      >
        <Wordmark size={44} />
        <div
          style={{
            display: "flex",
            flexGrow: 1,
            flexDirection: "column",
            justifyContent: "center",
          }}
        >
          <RepoName
            owner={data.username}
            repo={data.repo}
            width={columnWidth}
            maxSize={diagram ? 112 : 164}
            height={footInline ? 300 : 250}
          />
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: footInline ? "row" : "column",
            alignItems: footInline ? "center" : "flex-start",
            gap: footInline ? 26 : 14,
          }}
        >
          {stars && (
            <FactKey>
              <Star size={28} />
              {stars}
            </FactKey>
          )}
          <div
            style={{
              display: "flex",
              fontFamily: MONO,
              fontSize: 24,
              letterSpacing: "-0.02em",
              color: E6.ink2,
            }}
          >
            {site}
          </div>
          {/* Words only (no stored layout to draw from): the way to it. */}
          {!diagram && (
            <div style={{ display: "flex", marginLeft: "auto" }}>
              <PurpleKey size={26}>Explore the diagram →</PurpleKey>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** The repository card as Satori elements (tests and benchmarks draw this). */
export function repoCardElement(data: RepoCardData) {
  return <RepoCard {...data} />;
}

export async function createRepoSocialImage(data: RepoCardData) {
  const fonts = await getPictureFonts();

  return new ImageResponse(repoCardElement(data), {
    ...SIZE,
    fonts,
    headers: SOCIAL_IMAGE_CACHE_HEADERS,
  });
}

type ReportCardData = {
  kicker: string;
  title: string;
  figures: Array<{ value: string; label: string }>;
};

function ReportCard({ kicker, title, figures }: ReportCardData) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        padding: `${TOP}px ${SIDE}px ${BOTTOM}px`,
        backgroundColor: lightAt(SIZE.height / 2),
        backgroundImage: lightBetween(0, SIZE.height),
        fontFamily: "Archivo",
        color: E6.ink,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Wordmark size={44} />
        <div
          style={{
            display: "flex",
            fontFamily: MONO,
            fontSize: 24,
            letterSpacing: "-0.01em",
            color: E6.ink2,
          }}
        >
          {kicker}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          marginTop: 36,
          fontSize: 66,
          fontWeight: 700,
          lineHeight: 1.04,
          letterSpacing: "-0.035em",
          color: E6.ink,
        }}
      >
        {/* Hyphenated words stay whole (a non-breaking hyphen). */}
        {title.replace(/-/gu, "‑")}
      </div>
      <div
        style={{
          display: "flex",
          gap: 20,
          marginTop: "auto",
        }}
      >
        {figures.map((figure) => (
          <Tile
            key={figure.label}
            top={E6.tileTop}
            bottom={E6.tileBot}
            radius={20}
            style={{
              alignItems: "center",
              flex: 1,
              padding: "22px 26px",
            }}
          >
            <div
              style={{
                display: "flex",
                flexShrink: 0,
                fontSize: 84,
                fontWeight: 700,
                lineHeight: 1,
                letterSpacing: "-0.04em",
                color: E6.accent,
              }}
            >
              {figure.value}
            </div>
            <div
              style={{
                display: "flex",
                marginLeft: 22,
                fontSize: 27,
                lineHeight: 1.25,
                color: E6.ink,
              }}
            >
              {figure.label}
            </div>
          </Tile>
        ))}
      </div>
    </div>
  );
}

export async function createReportSocialImage(data: ReportCardData) {
  const fonts = await getPictureFonts();

  return new ImageResponse(<ReportCard {...data} />, {
    ...SIZE,
    fonts,
    headers: SOCIAL_IMAGE_CACHE_HEADERS,
  });
}
