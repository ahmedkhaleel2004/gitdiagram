/**
 * A diagram's layout as plain data: where Mermaid put each group, part,
 * connection and connection label, in the diagram's own coordinates. The
 * carved renderer (src/components/e6/carved-diagram.tsx) draws it; the
 * extractor (./extract-layout.ts) reads it off a Mermaid render. Everything
 * here is pure, so it runs (and is tested) anywhere.
 */

interface CarvedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CarvedTone =
  | "toneBlue"
  | "toneAmber"
  | "toneMint"
  | "toneRose"
  | "toneIndigo"
  | "toneTeal"
  | "toneNeutral";

export type CarvedShape = "rect" | "circle" | "database" | "hexagon";

interface CarvedGroup extends CarvedBox {
  id: string;
  label: string;
}

export interface CarvedNode extends CarvedBox {
  id: string;
  /** The part's name. */
  title: string;
  /** Its short description, when the diagram gave one. */
  detail: string | null;
  /** The file (or folder, ending in "/") it opens, for the small line. */
  file: string | null;
  /** Where pressing it goes: the file on GitHub. */
  href: string | null;
  tone: CarvedTone;
  shape: CarvedShape;
}

interface CarvedEdge {
  id: string;
  from: string;
  to: string;
  /** The connection's route, from `from` to `to` (an SVG path). */
  d: string;
  dashed?: boolean;
}

interface CarvedLabel extends CarvedBox {
  /** The id of the edge it names. */
  id: string;
  text: string;
}

export interface CarvedLayout {
  viewBox: CarvedBox;
  groups: CarvedGroup[];
  nodes: CarvedNode[];
  edges: CarvedEdge[];
  labels: CarvedLabel[];
}

export type Point = [number, number];

const TONES = new Set<CarvedTone>([
  "toneBlue",
  "toneAmber",
  "toneMint",
  "toneRose",
  "toneIndigo",
  "toneTeal",
  "toneNeutral",
]);

/** The tone class Mermaid put on a node (`toneBlue`...), or neutral. */
export function toneFromClasses(classes: Iterable<string>): CarvedTone {
  for (const name of classes) {
    if (TONES.has(name as CarvedTone)) return name as CarvedTone;
  }
  return "toneNeutral";
}

/** The shape GitDiagram drew, from the SVG element Mermaid used for it. */
export function shapeFromTag(tagName: string | undefined): CarvedShape {
  switch (tagName?.toLowerCase()) {
    case "circle":
      return "circle";
    // Mermaid draws the database cylinder as a path and the hexagon as a
    // polygon; boxes, queues and documents are rects.
    case "path":
      return "database";
    case "polygon":
      return "hexagon";
    default:
      return "rect";
  }
}

/** `…-flowchart-node_api-12` → `node_api`. */
export function nodeIdFromElementId(elementId: string): string {
  return elementId.replace(/^.*flowchart-(.*)-\d+$/, "$1");
}

/** `…-group_core` → `group_core`. */
export function groupIdFromElementId(elementId: string): string {
  const index = elementId.indexOf("group_");
  return index >= 0 ? elementId.slice(index) : elementId;
}

/**
 * The two ends of an edge from its Mermaid id, `L_<from>_<to>_<n>`. Node ids
 * may contain underscores themselves, so the split is checked against the
 * diagram's real node ids.
 */
export function edgeEndpoints(
  edgeId: string,
  nodeIds: ReadonlySet<string>,
): { from: string; to: string } | null {
  const body = edgeId.replace(/^L_/, "").replace(/_\d+$/, "");
  for (let i = body.indexOf("_"); i > 0; i = body.indexOf("_", i + 1)) {
    const from = body.slice(0, i);
    const to = body.slice(i + 1);
    if (nodeIds.has(from) && nodeIds.has(to)) return { from, to };
  }
  return null;
}

/**
 * The file a GitHub link opens, for the small line under a part's name:
 * `…/blob/main/src/app.py` → `app.py`, a folder (`/tree/`) → `routes/`.
 */
export function fileFromHref(href: string | null | undefined): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.hostname !== "github.com") return null;
  // /owner/repo/(blob|tree)/branch/path...
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 5 || (parts[2] !== "blob" && parts[2] !== "tree"))
    return null;
  let name = parts[parts.length - 1]!;
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep it as written
  }
  return parts[2] === "tree" ? `${name}/` : name;
}

const ENTITY: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Undo the escaping GitDiagram's compiler and Mermaid apply to label text. */
export function decodeLabelText(text: string): string {
  // One pass, so a decoded "#" never starts another code.
  return text
    .replace(
      /[&#]#?(\d+);|[&#]([a-z]+);/g,
      (whole, code: string | undefined, name: string | undefined) =>
        code !== undefined
          ? String.fromCodePoint(Number(code))
          : (ENTITY[name!] ?? whole),
    )
    .trim();
}

/**
 * Each node's label lines as written in the Mermaid source (split at
 * `<br/>`), by node id. Rendered text loses the difference between a line
 * break and a wrapped long name; the source keeps it.
 */
export function mermaidNodeLabels(source: string): Map<string, string[]> {
  const labels = new Map<string, string[]>();
  const pattern =
    /^\s*([A-Za-z][\w-]*)\s*(?:\[\(|\(\(|\{\{|\[\[|\[\/|\[|\(|>)"(.*)"(?:\)\]|\)\)|\}\}|\]\]|\/\]|\]|\))\s*$/;
  for (const line of source.split("\n")) {
    const match = pattern.exec(line);
    if (!match) continue;
    labels.set(
      match[1]!,
      match[2]!
        .split(/<br\s*\/?>/i)
        .map(decodeLabelText)
        .filter(Boolean),
    );
  }
  return labels;
}

const FILE_LINE = /^\[(.+)\]$/;

/**
 * A part's name, description and file from its label lines. With the
 * source's own lines this is exact; from rendered lines, a long name that
 * wrapped reads as name + description, which only shortens the name.
 */
export function splitNodeLines(lines: readonly string[]): {
  title: string;
  detail: string | null;
  file: string | null;
} {
  const clean = lines.map((line) => line.trim()).filter(Boolean);
  let file: string | null = null;
  const last = clean[clean.length - 1];
  const fileMatch = last ? FILE_LINE.exec(last) : null;
  if (fileMatch) {
    file = fileMatch[1]!.trim();
    clean.pop();
  }
  const [title = "", ...rest] = clean;
  return { title, detail: rest.length ? rest.join(" ") : null, file };
}

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/**
 * The corners of an SVG path, as an orthogonal polyline: Mermaid's rounded
 * bends (Q), line jumps (A) and straight runs collapse to the points where
 * the route turns. Absolute commands only, which is what Mermaid writes.
 */
export function pathCorners(d: string): Point[] {
  // The viewer's carvings read the same few paths thousands of times (35
  // carvings, each spread over up to 24 rounds): parse each once. Callers
  // get their own copy, so one that moves a point changes nothing here.
  let corners = parsedCorners.get(d);
  if (!corners) {
    corners = parseCorners(d);
    if (parsedCorners.size >= MAX_PARSED_CORNERS) parsedCorners.clear();
    parsedCorners.set(d, corners);
  }
  return corners.map(([x, y]): Point => [x, y]);
}

const MAX_PARSED_CORNERS = 4096;
const parsedCorners = new Map<string, readonly Point[]>();

function parseCorners(d: string): Point[] {
  const out: Point[] = [];
  const commands = d.match(/[MLHVQCSTAZ][^MLHVQCSTAZ]*/gi) ?? [];
  let current: Point = [0, 0];
  for (const command of commands) {
    const type = command[0]!.toUpperCase();
    const n = (command.slice(1).match(NUMBER) ?? []).map(Number);
    let next: Point | null = null;
    switch (type) {
      case "M":
      case "L":
      case "T":
        for (let i = 0; i + 1 < n.length; i += 2) {
          next = [n[i]!, n[i + 1]!];
          out.push(next);
        }
        break;
      case "H":
        if (n.length) {
          next = [n[n.length - 1]!, current[1]];
          out.push(next);
        }
        break;
      case "V":
        if (n.length) {
          next = [current[0], n[n.length - 1]!];
          out.push(next);
        }
        break;
      case "Q":
        // The control point is the true corner of a rounded bend; the
        // curve's end lies on the next straight run.
        for (let i = 0; i + 3 < n.length; i += 4) {
          out.push([n[i]!, n[i + 1]!]);
          next = [n[i + 2]!, n[i + 3]!];
        }
        break;
      case "C":
      case "S": {
        const step = type === "C" ? 6 : 4;
        for (let i = 0; i + step - 1 < n.length; i += step) {
          next = [n[i + step - 2]!, n[i + step - 1]!];
          out.push(next);
        }
        break;
      }
      case "A":
        for (let i = 0; i + 6 < n.length; i += 7) {
          next = [n[i + 5]!, n[i + 6]!];
          out.push(next);
        }
        break;
    }
    if (next) current = next;
  }
  return simplifyPolyline(out);
}

/** Drop repeated points and the middle of any three in a straight line. */
function simplifyPolyline(points: readonly Point[]): Point[] {
  const unique: Point[] = [];
  for (const point of points) {
    const last = unique[unique.length - 1];
    if (
      last &&
      Math.abs(point[0] - last[0]) < 0.5 &&
      Math.abs(point[1] - last[1]) < 0.5
    )
      continue;
    unique.push(point);
  }
  if (unique.length < 3) return unique;
  const result: Point[] = [unique[0]!];
  for (let i = 1; i < unique.length - 1; i++) {
    const a = result[result.length - 1]!;
    const b = unique[i]!;
    const c = unique[i + 1]!;
    // Collinear when the cross product is ~0 (covers diagonal runs too).
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const span = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
    if (Math.abs(cross) / span > 0.5) result.push(b);
  }
  result.push(unique[unique.length - 1]!);
  return result;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** A polyline as a compact SVG path: `M x,y L x,y …`. */
export function polylinePath(points: readonly Point[]): string {
  return points
    .map(([x, y], i) => `${i ? "L" : "M"}${round(x)},${round(y)}`)
    .join("");
}

/** The same layout with every coordinate cut to one decimal. */
export function roundLayout(layout: CarvedLayout): CarvedLayout {
  const box = <T extends CarvedBox>(item: T): T => ({
    ...item,
    x: round(item.x),
    y: round(item.y),
    w: round(item.w),
    h: round(item.h),
  });
  return {
    viewBox: box(layout.viewBox),
    groups: layout.groups.map(box),
    nodes: layout.nodes.map(box),
    edges: layout.edges.map((edge) => ({
      ...edge,
      d: polylinePath(pathCorners(edge.d)),
    })),
    labels: layout.labels.map(box),
  };
}

export type Segment = { a: Point; b: Point };

/** A connection's straight runs, longer than `min`. */
export function segmentsOf(d: string, min = 1): Segment[] {
  const points = pathCorners(d);
  const out: Segment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > min) out.push({ a, b });
  }
  return out;
}

export const vertical = ({ a, b }: Segment) => Math.abs(a[0] - b[0]) < 0.5;
export const horizontal = ({ a, b }: Segment) => Math.abs(a[1] - b[1]) < 0.5;

// Two runs closer than this, side by side, read as one bundle.
const BUNDLE_GAP = 20;
// Shorter shared stretches are only connections setting off together.
const BUNDLE_MIN_RUN = 60;

/**
 * How far, in the diagram's units, its connections run side by side in
 * bundles: the long parallel lines ELK draws from a part with many
 * connections, which no reader can follow.
 */
export function bundledLength(
  layout: CarvedLayout,
  gapLimit = BUNDLE_GAP,
): number {
  const runs = layout.edges.flatMap((edge) =>
    segmentsOf(edge.d).map((segment) => ({ edge: edge.id, ...segment })),
  );
  let total = 0;
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const p = runs[i]!;
      const q = runs[j]!;
      if (p.edge === q.edge) continue;
      // Along x for horizontal runs, along y for vertical ones.
      const axis = vertical(p) && vertical(q) ? 1 : 0;
      if (axis === 0 && !(horizontal(p) && horizontal(q))) continue;
      const gap = Math.abs(p.a[1 - axis]! - q.a[1 - axis]!);
      if (gap < 0.5 || gap > gapLimit) continue;
      const overlap =
        Math.min(
          Math.max(p.a[axis], p.b[axis]),
          Math.max(q.a[axis], q.b[axis]),
        ) -
        Math.max(
          Math.min(p.a[axis], p.b[axis]),
          Math.min(q.a[axis], q.b[axis]),
        );
      if (overlap > BUNDLE_MIN_RUN) total += overlap;
    }
  }
  return total;
}

/**
 * Past this much bundling, the diagram is laid out again with connections
 * sharing trunks: fastapi's router and flask's app (a dozen connections
 * each) bundle about 6,000 units; diagrams that read well stay under 400.
 */
export const BUNDLED_LAYOUT = 2000;
