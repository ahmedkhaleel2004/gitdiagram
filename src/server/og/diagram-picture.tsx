import { ImageResponse } from "next/og";

import type { DiagramGraph, DiagramGraphNode } from "~/features/diagram/graph";
import { toneClassForNode } from "~/server/generate/graph";
import {
  E6,
  Kicker,
  MONO,
  Pocket,
  PurpleKey,
  Slab,
  Tile,
  Wordmark,
  canDrawText,
  getPictureFonts,
  truncate,
} from "~/server/og/e6";

export { truncate } from "~/server/og/e6";

// A README picture of a repository's diagram, in the site's look: its groups
// milled into the slab as pockets and its parts raised in them as keys, in
// the diagram's own tones. Drawn without a browser (Satori, then resvg), once
// per diagram and picture version (stored-picture.ts). Keep it free of
// box-shadows and filters: e6.tsx says why.

const DIAGRAM_PICTURE_SIZE = { width: 1200, height: 630 } as const;

// Camo (GitHub's image proxy) and browsers check back hourly; the CDN keeps a
// day and is refreshed on demand when the diagram is made again.
export const DIAGRAM_PICTURE_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
  "CDN-Cache-Control": "public, max-age=86400, stale-while-revalidate=86400",
  "Vercel-CDN-Cache-Control":
    "public, max-age=86400, stale-while-revalidate=86400",
  "X-Content-Type-Options": "nosniff",
} as const;

// The carved diagram's tones (the --e6-t-* tokens): the two lights of a key.
const TONES = {
  toneNeutral: { top: E6.tileTop, bottom: E6.tileBot },
  toneBlue: { top: "#fbfaff", bottom: "#f0ecf8" },
  toneAmber: { top: "#f8f0ff", bottom: "#ecdcfd" },
  toneMint: { top: "#f6f8fb", bottom: "#e9edf4" },
  toneRose: { top: "#fdf2f6", bottom: "#f5e2ea" },
  toneIndigo: { top: "#f7f1ff", bottom: "#ebe0fb" },
  toneTeal: { top: "#f5fafb", bottom: "#e7f0f3" },
} as const;

type Tone = (typeof TONES)[keyof typeof TONES];

// The slab's inner width: the picture less the table's margin and the
// slab's own padding.
const PADDING_X = 40;
const CONTENT_WIDTH = DIAGRAM_PICTURE_SIZE.width - 44 - PADDING_X * 2;
const BODY_HEIGHT = 356;
const GAP = 14;
const GROUP_PADDING = 14;
const GROUP_LABEL_HEIGHT = 26;
const LINE_HEIGHT = 40;
const LINE_GAP = 9;
const FONT_SIZE = 19;
// Archivo SemiBold at 19px averages about 9px a character; a cut that still
// runs over ends in Satori's own ellipsis.
const CHARACTER_WIDTH = FONT_SIZE * 0.47;
// A lone block's parts sit in columns about this wide.
const LONE_COLUMN = 250;

function toneFor(node: DiagramGraphNode, groupOrder: Map<string, number>) {
  const name = toneClassForNode(node, groupOrder) as keyof typeof TONES;
  return TONES[name] ?? TONES.toneNeutral;
}

/** A part's name; its file's where the picture cannot draw the name. */
function drawableLabel(node: DiagramGraphNode): string | null {
  if (canDrawText(node.label)) return node.label;
  const file = node.path?.split("/").filter(Boolean).pop();
  return file && canDrawText(file) ? file : null;
}

interface PictureBlock {
  label: string | null;
  nodes: Array<{ label: string; tone: Tone }>;
}

/** Group the diagram's parts the way the diagram does. */
export function pictureBlocks(graph: DiagramGraph): PictureBlock[] {
  const groupOrder = new Map(
    graph.groups.map((group, index) => [group.id, index]),
  );
  const toned = (node: DiagramGraphNode) => {
    const label = drawableLabel(node);
    return label === null ? [] : [{ label, tone: toneFor(node, groupOrder) }];
  };
  const blocks: PictureBlock[] = [];
  for (const group of graph.groups) {
    const nodes = graph.nodes
      .filter((node) => node.groupId === group.id)
      .flatMap(toned);
    if (!nodes.length) continue;
    blocks.push({
      label: canDrawText(group.label) ? group.label : null,
      nodes,
    });
  }
  const loose = graph.nodes
    .filter((node) => !node.groupId || !groupOrder.has(node.groupId))
    .flatMap(toned);
  if (loose.length)
    blocks.push({
      label: blocks.length ? "Other parts" : null,
      nodes: loose,
    });
  return blocks;
}

const BLOCK_CHROME = GROUP_PADDING * 2 + GROUP_LABEL_HEIGHT;
const MIN_LINES = 2;

function blockHeight(lines: number) {
  return BLOCK_CHROME + lines * (LINE_HEIGHT + LINE_GAP) - LINE_GAP;
}

function columnHeight(lines: number[]) {
  return (
    lines.reduce((total, count) => total + blockHeight(count), 0) +
    (lines.length - 1) * GAP
  );
}

export interface PlacedBlock {
  block: PictureBlock;
  /** Parts drawn; the rest are summed up as "+N more". */
  shown: number;
}

/**
 * Stack the blocks in up to four columns, each block under the shortest
 * column so far, then trim the longest lists until every column fits.
 */
export function pictureColumns(blocks: PictureBlock[]) {
  const lone = blocks.length === 1 && !blocks[0]!.label ? blocks[0]! : null;
  if (lone) {
    // No groups: one block, its parts spread over several columns.
    const inner = CONTENT_WIDTH - GROUP_PADDING * 2;
    const rows = Math.floor(
      (BODY_HEIGHT - GROUP_PADDING * 2 + LINE_GAP) / (LINE_HEIGHT + LINE_GAP),
    );
    const capacity = rows * Math.max(1, Math.floor(inner / LONE_COLUMN));
    const total = lone.nodes.length;
    return {
      width: CONTENT_WIDTH,
      columns: [
        [{ block: lone, shown: total <= capacity ? total : capacity - 1 }],
      ],
    };
  }
  const count = Math.max(1, Math.min(4, blocks.length));
  const width = Math.floor((CONTENT_WIDTH - (count - 1) * GAP) / count);
  const columns: PictureBlock[][] = Array.from({ length: count }, () => []);
  const heights = new Array<number>(count).fill(-GAP);
  for (const block of blocks) {
    const shortest = heights.indexOf(Math.min(...heights));
    columns[shortest]!.push(block);
    heights[shortest]! += blockHeight(block.nodes.length) + GAP;
  }
  const placed = columns.map((column) => {
    const lines = column.map((block) => block.nodes.length);
    // Two lines a group where possible; a crowded column keeps one, which
    // then only counts the group's parts.
    for (const floor of [MIN_LINES, 1]) {
      while (columnHeight(lines) > BODY_HEIGHT) {
        const longest = lines.indexOf(Math.max(...lines));
        if (lines[longest]! <= floor) break;
        lines[longest]! -= 1;
      }
    }
    return column.map((block, index): PlacedBlock => {
      const available = lines[index]!;
      return {
        block,
        // The last line of a trimmed list says how many more there are.
        shown:
          available >= block.nodes.length
            ? block.nodes.length
            : Math.max(0, available - 1),
      };
    });
  });
  return { width, columns: placed.filter((column) => column.length) };
}

function NodeLine({
  label,
  tone,
  width,
}: {
  label: string;
  tone: Tone;
  width: number;
}) {
  return (
    <Tile
      top={tone.top}
      bottom={tone.bottom}
      radius={10}
      style={{
        alignItems: "center",
        width,
        height: LINE_HEIGHT,
        padding: "0 12px",
        color: E6.ink,
        fontSize: FONT_SIZE,
        fontWeight: 600,
        letterSpacing: "-0.01em",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {truncate(label, Math.floor((width - 24) / CHARACTER_WIDTH))}
    </Tile>
  );
}

function MoreLine({ count, only }: { count: number; only: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        height: LINE_HEIGHT,
        padding: "0 12px",
        fontFamily: MONO,
        fontSize: 14,
        color: E6.muted,
      }}
    >
      {only ? `${count} parts` : `+${count} more`}
    </div>
  );
}

function Block({
  placed: { block, shown },
  width,
}: {
  placed: PlacedBlock;
  width: number;
}) {
  const inner = width - GROUP_PADDING * 2;
  // Without groups, one block holds every part in several columns.
  const lineColumns = block.label
    ? 1
    : Math.max(1, Math.floor(inner / LONE_COLUMN));
  const lineWidth = Math.floor(
    (inner - (lineColumns - 1) * LINE_GAP) / lineColumns,
  );
  const nodes = block.nodes.slice(0, shown);
  const hidden = block.nodes.length - nodes.length;

  return (
    <Pocket
      radius={18}
      style={{
        flexDirection: "column",
        width,
        flexShrink: 0,
        padding: GROUP_PADDING,
        paddingTop: block.label ? 12 : GROUP_PADDING,
      }}
    >
      {block.label && (
        <div
          style={{
            display: "flex",
            height: GROUP_LABEL_HEIGHT - 2,
            paddingLeft: 2,
            fontFamily: MONO,
            fontSize: 12.5,
            letterSpacing: "0.07em",
            textTransform: "uppercase",
            color: E6.muted,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {truncate(block.label, Math.floor((inner - 4) / 9.9))}
        </div>
      )}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: LINE_GAP,
          marginTop: block.label ? 2 : 0,
        }}
      >
        {nodes.map((node, index) => (
          <NodeLine
            key={`${index}:${node.label}`}
            label={node.label}
            tone={node.tone}
            width={lineWidth}
          />
        ))}
        {hidden > 0 && <MoreLine count={hidden} only={nodes.length === 0} />}
      </div>
    </Pocket>
  );
}

function titleSizes(owner: string, repo: string) {
  const length = owner.length + repo.length + 3;
  if (length > 56) return 26;
  if (length > 40) return 32;
  return 38;
}

function DiagramPicture({
  username,
  repo,
  graph,
}: {
  username: string;
  repo: string;
  graph: DiagramGraph;
}) {
  const layout = pictureColumns(pictureBlocks(graph));
  const owner = truncate(username, 34);
  const name = truncate(repo, 46);
  const size = titleSizes(owner, name);
  const parts = graph.nodes.length;
  const links = graph.edges.length;

  return (
    <Slab padding={`28px ${PADDING_X}px 26px`}>
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          height: 74,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", width: 860 }}>
          <Kicker size={13}>Architecture diagram</Kicker>
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              marginTop: 10,
              fontSize: size,
              lineHeight: 1.1,
              letterSpacing: "-0.03em",
              whiteSpace: "nowrap",
              overflow: "hidden",
            }}
          >
            <span style={{ fontWeight: 400, color: E6.ink2 }}>{owner}</span>
            <span
              style={{ fontWeight: 400, color: E6.faint, margin: "0 0.22em" }}
            >
              /
            </span>
            <span style={{ fontWeight: 700, color: E6.ink }}>{name}</span>
          </div>
        </div>
        <Wordmark size={24} />
      </div>
      <div
        style={{
          display: "flex",
          gap: GAP,
          width: CONTENT_WIDTH,
          height: BODY_HEIGHT,
          marginTop: 18,
        }}
      >
        {layout.columns.map((column, columnIndex) => (
          <div
            key={columnIndex}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: GAP,
              width: layout.width,
              height: BODY_HEIGHT,
            }}
          >
            {column.map((placed, index) => (
              <Block
                key={`${index}:${placed.block.label ?? ""}`}
                placed={placed}
                width={layout.width}
              />
            ))}
          </div>
        ))}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: "auto",
        }}
      >
        <div
          style={{
            display: "flex",
            fontFamily: MONO,
            fontSize: 15,
            color: E6.muted,
          }}
        >
          {`${parts} ${parts === 1 ? "part" : "parts"} · ${links} ${links === 1 ? "connection" : "connections"} · gitdiagram.com`}
        </div>
        <PurpleKey size={18}>Explore it interactively →</PurpleKey>
      </div>
    </Slab>
  );
}

type DiagramPictureData = {
  username: string;
  repo: string;
  graph: DiagramGraph;
};

/** The picture as Satori elements (tests and benchmarks draw this). */
export function diagramPictureElement(data: DiagramPictureData) {
  return <DiagramPicture {...data} />;
}

export async function createDiagramPicture(data: DiagramPictureData) {
  const fonts = await getPictureFonts();
  return new ImageResponse(diagramPictureElement(data), {
    ...DIAGRAM_PICTURE_SIZE,
    fonts,
    headers: DIAGRAM_PICTURE_CACHE_HEADERS,
  });
}
