import {
  pathCorners,
  type CarvedLayout,
  type CarvedNode,
  type CarvedTone,
  type Point,
} from "~/features/diagram/carved-layout";

/**
 * Turns a diagram layout into what the carved renderer draws, in CSS
 * pixels: the diagram's positions are scaled, but text keeps its size, so
 * every key grows to hold its name and file and the channels are re-cut to
 * meet the keys' real edges. Pure: text widths come from `measure`.
 */

export type MeasureKind = "title" | "file" | "label" | "group";
/**
 * Text widths in CSS pixels. `size` is the text size it measures at (1, the
 * standard, when unset): a carving takes its keys' and labels' room from it.
 */
export interface Measure {
  (text: string, kind: MeasureKind): number;
  size?: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CutoutBox extends Rect {
  rx: number;
}

export interface CarvedTile extends Rect {
  id: string;
  title: string;
  file: string | null;
  href: string | null;
  tone: CarvedTone;
  /** A circle (the diagram's entry point, usually). */
  round: boolean;
  /** A long name with no file line, folded onto two lines. */
  wrap: boolean;
  /** Its file name runs onto a second line (a viewer sets this). */
  fileWrap?: boolean;
  /** Steps from the diagram's entry: the order keys rise in. */
  depth: number;
}

export interface CarvedPocket extends Rect {
  id: string;
  label: string;
  /** The keys inside it. */
  members: string[];
  /** Where the engraved group name sits (cuts stop around it). */
  labelBox: Rect;
}

export interface CarvedGroove {
  id: string;
  from: string;
  to: string;
  /** The channel, rounded at its bends, ending just short of `to`. */
  d: string;
  dashed: boolean;
  /** The notch at the end that shows direction. */
  tip: { x: number; y: number; angle: number };
}

interface CarvedEdgeLabel extends Rect {
  /** The edge it names. */
  id: string;
  text: string;
}

export interface CarvedGeometry {
  scale: number;
  /** Its text size (1, the standard, when unset): see Measure. */
  text?: number;
  tiles: CarvedTile[];
  pockets: CarvedPocket[];
  grooves: CarvedGroove[];
  labels: CarvedEdgeLabel[];
  /** Everything drawn, in the plane's pixels. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
}

// At the standard text size (Measure.size 1); every one grows with the
// text. Keep in step with carved-diagram.module.css.
const TILE_PAD = 26; // title: 12px each side + the rim
export const FILE_PAD = 38; // file line: padding + the ↗ that appears on hover
export const FOLDED_FILE_PAD = 26; // a folded key shows no ↗
const MAX_FILE_W = 250; // longer file names are cut with an ellipsis
const TILE_H = 40;
const TILE_H_FILE = 52;
const TILE_FOLD_PAD = 20;
const TITLE_LINE = 14.4; // 12.5px at a 1.15 line height
export const FILE_LINE = 13;
const MIN_ROUND = 76;
export const POCKET_PAD = 14;
const POCKET_HEAD = 34; // room above the first key for the group's name
const GROUP_NAME_H = 20;
/** Past this width a name with no file folds (and folds to no less than
 *  FOLD_MIN); a folded key's sides. */
const FOLD_AT = 118;
const FOLD_MIN = 96;
const FOLD_SIDES = 14;
/** A connection label's padding (both sides together) and height. */
export const LABEL_PAD = 14;
export const LABEL_H = 17;
const NEIGHBOUR_GAP = 12;
const TIP_GAP = 3;
const BEND = 9;

export const overlaps = (a: Rect, b: Rect, margin = 2) =>
  !(
    a.x + a.w < b.x - margin ||
    a.x > b.x + b.w + margin ||
    a.y + a.h < b.y - margin ||
    a.y > b.y + b.h + margin
  );

/** A polyline with its corners rounded to `radius`. */
export function roundedPath(points: readonly Point[], radius = BEND): string {
  const f = (n: number) => n.toFixed(1);
  if (!points.length) return "";
  let d = `M${f(points[0]![0])},${f(points[0]![1])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const c = points[i + 1]!;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const s = [
      b[0] + ((a[0] - b[0]) / l1) * r,
      b[1] + ((a[1] - b[1]) / l1) * r,
    ];
    const e = [
      b[0] + ((c[0] - b[0]) / l2) * r,
      b[1] + ((c[1] - b[1]) / l2) * r,
    ];
    d += `L${f(s[0]!)},${f(s[1]!)}Q${f(b[0])},${f(b[1])} ${f(e[0]!)},${f(e[1]!)}`;
  }
  const last = points[points.length - 1]!;
  return `${d}L${f(last[0])},${f(last[1])}`;
}

/** The arrowhead at a channel's end: its length and half its width. The
 *  repository page draws it larger (its channels are cut wider). */
export function tipSize(reading: boolean) {
  return reading ? { length: 8.5, half: 4.8 } : { length: 7, half: 4 };
}

/**
 * How far each of a channel's strokes stops short of the arrow's point:
 * the line just under the head's base (its round cap tucked in), the floor
 * and the lit lip (wider, the lip drawn shifted down-right) so their caps
 * end at the base too, and none of them shows through the head.
 */
export function channelTrims(reading: boolean) {
  const { length } = tipSize(reading);
  return {
    line: length - 0.5,
    floor: length + (reading ? 2.5 : 2),
    lip: length + (reading ? 1 : 0.8) + 1.7,
  };
}

/**
 * A channel that stops `by` short of its end, so its line ends at the
 * arrowhead's base instead of running on under it (a line seen through the
 * head, and a cap past its point, is what blurred the arrow's end).
 */
export function shaftPath(d: string, by: number): string {
  const points = pathCorners(d);
  if (points.length < 2) return d;
  const a = points[points.length - 2]!;
  const b = points[points.length - 1]!;
  const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
  // Only the last straight run shortens: the bend before it keeps its curve.
  const before = points.length > 2 ? points[points.length - 3]! : null;
  const bend = before
    ? Math.min(
        BEND,
        Math.hypot(a[0] - before[0], a[1] - before[1]) / 2,
        run / 2,
      )
    : 0;
  const cut = Math.min(by, run - bend - 0.5);
  if (cut <= 0) return d;
  const end = d.lastIndexOf("L");
  const f = (n: number) => n.toFixed(1);
  return `${d.slice(0, end)}L${f(b[0] - ((b[0] - a[0]) / run) * cut)},${f(b[1] - ((b[1] - a[1]) / run) * cut)}`;
}

function clipSegmentToAABB(
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  t0 = 0,
  t1 = 1,
): [number, number] | null {
  let lo = t0;
  let hi = t1;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > hi) return false;
      if (r > lo) lo = r;
    } else {
      if (r < lo) return false;
      if (r < hi) hi = r;
    }
    return true;
  };
  if (
    !clip(-dx, x0 - minX) ||
    !clip(dx, maxX - x0) ||
    !clip(-dy, y0 - minY) ||
    !clip(dy, maxY - y0)
  )
    return null;
  return hi > lo ? [lo, hi] : null;
}

function insideRoundedBox(px: number, py: number, box: CutoutBox): boolean {
  if (
    px < box.x - 1e-6 ||
    px > box.x + box.w + 1e-6 ||
    py < box.y - 1e-6 ||
    py > box.y + box.h + 1e-6
  )
    return false;
  const r = Math.min(box.rx, box.w / 2, box.h / 2);
  if (r <= 0) return true;
  const dx = Math.abs(px - (box.x + box.w / 2)) - (box.w / 2 - r);
  const dy = Math.abs(py - (box.y + box.h / 2)) - (box.h / 2 - r);
  if (dx <= 0 || dy <= 0) return true;
  return dx * dx + dy * dy <= r * r + 1e-6;
}

/** Exact [t0, t1] portion of segment (x0,y0)->(x0+dx,y0+dy) inside a rounded box. */
function segmentInRoundedBox(
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  box: CutoutBox,
): [number, number] | null {
  const aabb = clipSegmentToAABB(
    x0,
    y0,
    dx,
    dy,
    box.x,
    box.y,
    box.x + box.w,
    box.y + box.h,
  );
  if (!aabb) return null;
  let [t0, t1] = aabb;
  const r = Math.min(box.rx, box.w / 2, box.h / 2);
  if (r <= 0) return [t0, t1];
  if (
    insideRoundedBox(x0 + dx * t0, y0 + dy * t0, box) &&
    insideRoundedBox(x0 + dx * t1, y0 + dy * t1, box)
  )
    return [t0, t1];

  const corners: readonly [number, number, number, number, number, number][] = [
    [box.x, box.y, box.x + r, box.y + r, box.x + r, box.y + r],
    [
      box.x + box.w - r,
      box.y,
      box.x + box.w,
      box.y + r,
      box.x + box.w - r,
      box.y + r,
    ],
    [
      box.x,
      box.y + box.h - r,
      box.x + r,
      box.y + box.h,
      box.x + r,
      box.y + box.h - r,
    ],
    [
      box.x + box.w - r,
      box.y + box.h - r,
      box.x + box.w,
      box.y + box.h,
      box.x + box.w - r,
      box.y + box.h - r,
    ],
  ];
  const a = dx * dx + dy * dy;
  if (a === 0) return insideRoundedBox(x0, y0, box) ? [t0, t1] : null;
  for (const [minX, minY, maxX, maxY, cx, cy] of corners) {
    const cornerHit = clipSegmentToAABB(
      x0,
      y0,
      dx,
      dy,
      minX,
      minY,
      maxX,
      maxY,
      t0,
      t1,
    );
    if (!cornerHit) continue;
    const [u0, u1] = cornerHit;
    const ox = x0 - cx;
    const oy = y0 - cy;
    const b = 2 * (ox * dx + oy * dy);
    const c = ox * ox + oy * oy - r * r;
    const disc = b * b - 4 * a * c;
    if (disc <= 0) {
      if (u0 <= t0 + 1e-6) t0 = u1;
      if (u1 >= t1 - 1e-6) t1 = u0;
    } else {
      const root = Math.sqrt(disc);
      const s0 = (-b - root) / (2 * a);
      const s1 = (-b + root) / (2 * a);
      if (u0 <= t0 + 1e-6 && s0 > t0) t0 = Math.min(u1, s0);
      if (u1 >= t1 - 1e-6 && s1 < t1) t1 = Math.max(u0, s1);
    }
    if (t1 <= t0) return null;
  }
  return t1 > t0 ? [t0, t1] : null;
}

/** How far past a name's plate the channel under it is cut away. */
const LABEL_HALO = 2;

/** The boxes channels stop around: every label and group name. */
export function labelCutouts({
  labels,
  pockets,
}: Pick<CarvedGeometry, "labels" | "pockets">): CutoutBox[] {
  return [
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
}

/**
 * Cuts rounded-rect holes (connection labels, group names) directly out of
 * a channel path (`M`/`L`/`Q` commands), so the SVG needs no full-canvas
 * `<mask>` surface to rasterize on every pan or zoom tile.
 */
export function cutPathAroundBoxes(
  d: string,
  boxes: readonly CutoutBox[],
  offsetX = 0,
  offsetY = 0,
  pad = 0,
): string {
  if (!d || !boxes.length) return d;
  const shifted: CutoutBox[] = boxes.map((box) => ({
    x: box.x + offsetX - pad,
    y: box.y + offsetY - pad,
    w: box.w + pad * 2,
    h: box.h + pad * 2,
    rx: box.rx + pad,
  }));

  const cmds: (
    | { type: "M"; x: number; y: number }
    | { type: "L"; x: number; y: number }
    | { type: "Q"; cx: number; cy: number; x: number; y: number }
  )[] = [];
  const token = /([MLQ])([^MLQ]*)/g;
  let match: RegExpExecArray | null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const track = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  while ((match = token.exec(d)) !== null) {
    const type = match[1]!;
    const nums = match[2]!
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (type === "M" || type === "L") {
      const x = nums[0]!;
      const y = nums[1]!;
      track(x, y);
      cmds.push({ type, x, y });
    } else if (type === "Q") {
      const cx = nums[0]!;
      const cy = nums[1]!;
      const x = nums[2]!;
      const y = nums[3]!;
      track(cx, cy);
      track(x, y);
      cmds.push({ type: "Q", cx, cy, x, y });
    }
  }

  const relevant = shifted.filter(
    (b) => !(b.x + b.w < minX || b.x > maxX || b.y + b.h < minY || b.y > maxY),
  );
  if (!relevant.length) return d;

  const f = (n: number) => n.toFixed(1);
  let out = "";
  let penX = 0;
  let penY = 0;
  let open = false;
  let lastX = Number.NaN;
  let lastY = Number.NaN;

  const emitLine = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const segMinX = Math.min(x0, x1);
    const segMaxX = Math.max(x0, x1);
    const segMinY = Math.min(y0, y1);
    const segMaxY = Math.max(y0, y1);
    const cuts: [number, number][] = [];
    for (const box of relevant) {
      if (
        box.x + box.w < segMinX ||
        box.x > segMaxX ||
        box.y + box.h < segMinY ||
        box.y > segMaxY
      )
        continue;
      const hit = segmentInRoundedBox(x0, y0, dx, dy, box);
      if (hit) cuts.push(hit);
    }
    cuts.sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    for (const [c0, c1] of cuts) {
      if (c0 > cursor + 1e-4) {
        const sx = x0 + dx * cursor;
        const sy = y0 + dy * cursor;
        const ex = x0 + dx * c0;
        const ey = y0 + dy * c0;
        if (!open || Math.hypot(sx - lastX, sy - lastY) > 0.05) {
          out += `M${f(sx)},${f(sy)}`;
        }
        out += `L${f(ex)},${f(ey)}`;
        open = true;
        lastX = ex;
        lastY = ey;
      }
      if (c1 > cursor) {
        cursor = c1;
        open = false;
      }
    }
    if (cursor < 1 - 1e-4) {
      const sx = x0 + dx * cursor;
      const sy = y0 + dy * cursor;
      if (!open || Math.hypot(sx - lastX, sy - lastY) > 0.05) {
        out += `M${f(sx)},${f(sy)}`;
      }
      out += `L${f(x1)},${f(y1)}`;
      open = true;
      lastX = x1;
      lastY = y1;
    }
  };

  for (const cmd of cmds) {
    if (cmd.type === "M") {
      penX = cmd.x;
      penY = cmd.y;
      open = false;
    } else if (cmd.type === "L") {
      emitLine(penX, penY, cmd.x, cmd.y);
      penX = cmd.x;
      penY = cmd.y;
    } else {
      const qMinX = Math.min(penX, cmd.cx, cmd.x);
      const qMaxX = Math.max(penX, cmd.cx, cmd.x);
      const qMinY = Math.min(penY, cmd.cy, cmd.y);
      const qMaxY = Math.max(penY, cmd.cy, cmd.y);
      const touches = relevant.some(
        (b) =>
          !(
            b.x + b.w < qMinX ||
            b.x > qMaxX ||
            b.y + b.h < qMinY ||
            b.y > qMaxY
          ),
      );
      if (!touches) {
        if (!open || Math.hypot(penX - lastX, penY - lastY) > 0.05) {
          out += `M${f(penX)},${f(penY)}`;
        }
        out += `Q${f(cmd.cx)},${f(cmd.cy)} ${f(cmd.x)},${f(cmd.y)}`;
        open = true;
        lastX = cmd.x;
        lastY = cmd.y;
      } else {
        const steps = 8;
        let px = penX;
        let py = penY;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const u = 1 - t;
          const nx = u * u * penX + 2 * u * t * cmd.cx + t * t * cmd.x;
          const ny = u * u * penY + 2 * u * t * cmd.cy + t * t * cmd.y;
          emitLine(px, py, nx, ny);
          px = nx;
          py = ny;
        }
      }
      penX = cmd.x;
      penY = cmd.y;
    }
  }
  return out;
}

/** Steps from the entry points (circles, else parts nothing points to). */
export function depthFromEntry(layout: CarvedLayout): Map<string, number> {
  const incoming = new Map(layout.nodes.map((node) => [node.id, 0]));
  for (const edge of layout.edges)
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  const circles = layout.nodes.filter((node) => node.shape === "circle");
  const roots = (
    circles.length
      ? circles
      : layout.nodes.filter((node) => !incoming.get(node.id))
  ).map((node) => node.id);
  const depth = new Map(roots.map((id) => [id, 0]));
  const queue = [...roots];
  while (queue.length) {
    const id = queue.shift()!;
    for (const edge of layout.edges) {
      if (edge.from === id && !depth.has(edge.to)) {
        depth.set(edge.to, depth.get(id)! + 1);
        queue.push(edge.to);
      }
    }
  }
  return depth;
}

function tileFor(
  node: CarvedNode,
  scale: number,
  measure: Measure,
): Omit<CarvedTile, "depth"> {
  const L = (value: number) => value * scale;
  const T = (value: number) => value * (measure.size ?? 1);
  const round = node.shape === "circle";
  const titleW = measure(node.title, "title") + T(TILE_PAD);
  const fileW = node.file
    ? Math.min(measure(node.file, "file") + T(FILE_PAD), T(MAX_FILE_W))
    : 0;
  let w = round
    ? Math.max(L(node.w), T(MIN_ROUND))
    : Math.max(L(node.w), titleW, fileW);
  let h = round ? w : Math.max(L(node.h), T(node.file ? TILE_H_FILE : TILE_H));
  let wrap = false;
  // A long name with no file line folds onto two lines instead of
  // crowding its neighbours.
  if (!round && !node.file && titleW > Math.max(L(node.w) + 10, T(FOLD_AT))) {
    wrap = true;
    w = Math.max(L(node.w), Math.ceil(titleW * 0.62) + T(FOLD_SIDES));
    h = T(TILE_H_FILE);
  }
  const cx = L(node.x + node.w / 2);
  const cy = L(node.y + node.h / 2);
  return {
    id: node.id,
    title: node.title,
    file: node.file,
    href: node.href,
    tone: node.tone,
    round,
    wrap,
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
  };
}

/**
 * Keys sized to their text can grow into a neighbour in the same row.
 * Each key gets at most its share of the room between it and the nearest
 * neighbour level with it; one that needs more folds its name onto two
 * lines (and cuts a long file name short) instead.
 */
function makeRoom(
  tiles: CarvedTile[],
  nodes: readonly CarvedNode[],
  scale: number,
  measure: Measure,
) {
  const T = (value: number) => value * (measure.size ?? 1);
  const centers = tiles.map((tile) => tile.x + tile.w / 2);
  const rows = tiles.map((tile) => [tile.y, tile.y + tile.h] as const);
  tiles.forEach((tile, i) => {
    if (tile.round) return;
    let room = Infinity;
    tiles.forEach((other, j) => {
      if (i === j) return;
      const level = rows[i]![0] < rows[j]![1] && rows[j]![0] < rows[i]![1];
      if (level)
        room = Math.min(
          room,
          Math.abs(centers[i]! - centers[j]!) - NEIGHBOUR_GAP,
        );
    });
    if (tile.w <= room) return;
    const node = nodes[i]!;
    const minimum = node.w * scale;
    const titleW = measure(node.title, "title") + T(TILE_PAD);
    const folded = Math.ceil(titleW * 0.6) + T(FOLD_SIDES);
    // A folded key drops the ↗ beside its file, so the file keeps room.
    const fileW = tile.file
      ? Math.min(measure(tile.file, "file") + T(FOLDED_FILE_PAD), T(MAX_FILE_W))
      : 0;
    const w = Math.max(
      minimum,
      Math.min(room, Math.max(folded, fileW, T(FOLD_MIN))),
    );
    // Two lines usually do; a very long name in a tight spot gets three.
    const lines = Math.min(
      3,
      Math.max(
        2,
        Math.ceil(((titleW - T(TILE_PAD)) / (w - T(TILE_PAD))) * 1.12),
      ),
    );
    const h = T(
      TILE_FOLD_PAD + lines * TITLE_LINE + (tile.file ? FILE_LINE + 4 : 0),
    );
    const cx = centers[i]!;
    const cy = tile.y + tile.h / 2;
    Object.assign(tile, {
      wrap: true,
      x: cx - w / 2,
      w,
      y: cy - h / 2,
      h,
    });
  });
}

/** Ends a channel just short of its target key's (grown) edge. */
function endAtTile(points: Point[], tile: CarvedTile | undefined): Point[] {
  if (!tile || points.length < 2) return points;
  const out = points.map((p): Point => [p[0], p[1]]);
  const a = out[out.length - 2]!;
  const b = out[out.length - 1]!;
  const vertical = Math.abs(a[0] - b[0]) < 0.5;
  let end: Point;
  if (tile.round) {
    const cx = tile.x + tile.w / 2;
    const cy = tile.y + tile.h / 2;
    const r = tile.w / 2 + TIP_GAP;
    if (vertical) {
      const dy = Math.sqrt(Math.max(r * r - (b[0] - cx) ** 2, 0));
      end = [b[0], a[1] < cy ? cy - dy : cy + dy];
    } else {
      const dx = Math.sqrt(Math.max(r * r - (b[1] - cy) ** 2, 0));
      end = [a[0] < cx ? cx - dx : cx + dx, b[1]];
    }
  } else if (vertical) {
    end = [b[0], a[1] < b[1] ? tile.y - TIP_GAP : tile.y + tile.h + TIP_GAP];
  } else {
    end = [a[0] < b[0] ? tile.x - TIP_GAP : tile.x + tile.w + TIP_GAP, b[1]];
  }
  // Never let the last run turn back on itself.
  const before = Math.sign(vertical ? b[1] - a[1] : b[0] - a[0]);
  const after = Math.sign(vertical ? end[1] - a[1] : end[0] - a[0]);
  if (before !== 0 && after === before) out[out.length - 1] = end;
  return out;
}

export function carveLayout(
  layout: CarvedLayout,
  options: { scale: number; measure: Measure },
): CarvedGeometry {
  const { scale, measure } = options;
  const text = measure.size ?? 1;
  const L = (value: number) => value * scale;
  const T = (value: number) => value * text;
  const { tiles, pockets } = carveKeys(layout, options);
  const grooves = carveChannels(layout, tiles, scale);

  // Edge labels are stamped flat, only where they clear every key, group
  // name and earlier label.
  const taken: Rect[] = pockets.map((pocket) => pocket.labelBox);
  const labels: CarvedEdgeLabel[] = [];
  for (const label of layout.labels) {
    const w = measure(label.text, "label") + T(LABEL_PAD);
    const box = {
      x: L(label.x + label.w / 2) - w / 2,
      y: L(label.y + label.h / 2) - T(LABEL_H) / 2,
      w,
      h: T(LABEL_H),
    };
    if (tiles.some((tile) => overlaps(box, tile))) continue;
    if (taken.some((other) => overlaps(box, other))) continue;
    taken.push(box);
    labels.push({ id: label.id, text: label.text, ...box });
  }

  const boxes: Rect[] = [...tiles, ...pockets, ...labels];
  const bounds = {
    x0: Math.min(...boxes.map((box) => box.x)),
    y0: Math.min(...boxes.map((box) => box.y)),
    x1: Math.max(...boxes.map((box) => box.x + box.w)),
    y1: Math.max(...boxes.map((box) => box.y + box.h)),
  };
  for (const groove of grooves) {
    for (const [x, y] of pathCorners(groove.d)) {
      bounds.x0 = Math.min(bounds.x0, x);
      bounds.y0 = Math.min(bounds.y0, y);
      bounds.x1 = Math.max(bounds.x1, x);
      bounds.y1 = Math.max(bounds.y1, y);
    }
  }

  return { scale, text, tiles, pockets, grooves, labels, bounds };
}

/**
 * A carving's keys and the groups' pockets around them, before its
 * channels, labels and bounds: what carveLayout starts from, and all the
 * viewer's spreading needs to check most rounds.
 */
export function carveKeys(
  layout: CarvedLayout,
  options: { scale: number; measure: Measure },
): Pick<CarvedGeometry, "tiles" | "pockets"> {
  const { scale, measure } = options;
  const text = measure.size ?? 1;
  const L = (value: number) => value * scale;
  const T = (value: number) => value * text;
  const depth = depthFromEntry(layout);
  const deepest = Math.max(0, ...depth.values());

  const tiles: CarvedTile[] = layout.nodes.map((node) => ({
    ...tileFor(node, scale, measure),
    depth: depth.get(node.id) ?? deepest + 1,
  }));
  makeRoom(tiles, layout.nodes, scale, measure);
  const tileById = new Map(tiles.map((tile) => [tile.id, tile]));

  const pockets: CarvedPocket[] = layout.groups.map((group) => {
    let x0 = L(group.x);
    let y0 = L(group.y);
    let x1 = L(group.x + group.w);
    let y1 = L(group.y + group.h);
    const members: string[] = [];
    for (const node of layout.nodes) {
      const inside =
        node.x >= group.x - 1 &&
        node.y >= group.y - 1 &&
        node.x + node.w <= group.x + group.w + 1 &&
        node.y + node.h <= group.y + group.h + 1;
      if (!inside) continue;
      members.push(node.id);
      const tile = tileById.get(node.id)!;
      x0 = Math.min(x0, tile.x - T(POCKET_PAD));
      x1 = Math.max(x1, tile.x + tile.w + T(POCKET_PAD));
      y0 = Math.min(y0, tile.y - T(POCKET_HEAD));
      y1 = Math.max(y1, tile.y + tile.h + T(POCKET_PAD));
    }
    const labelW = measure(group.label, "group") + 12;
    return {
      id: group.id,
      label: group.label,
      members,
      x: x0,
      y: y0,
      w: x1 - x0,
      h: y1 - y0,
      labelBox: { x: x0 + 10, y: y0 + 8, w: labelW, h: T(GROUP_NAME_H) },
    };
  });

  // A group holds the groups inside it (with room for its own name over
  // theirs), smallest first, and is wide enough for its name.
  const area = (group: CarvedLayout["groups"][number]) => group.w * group.h;
  const order = layout.groups
    .map((group, index) => ({ group, index }))
    .sort((a, b) => area(a.group) - area(b.group));
  for (const { group, index } of order) {
    const pocket = pockets[index]!;
    for (const { group: other, index: inner } of order) {
      if (
        other === group ||
        area(other) >= area(group) ||
        other.x < group.x - 1 ||
        other.y < group.y - 1 ||
        other.x + other.w > group.x + group.w + 1 ||
        other.y + other.h > group.y + group.h + 1
      )
        continue;
      const child = pockets[inner]!;
      const x0 = Math.min(pocket.x, child.x - T(POCKET_PAD));
      const y0 = Math.min(pocket.y, child.y - T(GROUP_NAME_H) - 14);
      const x1 = Math.max(
        pocket.x + pocket.w,
        child.x + child.w + T(POCKET_PAD),
      );
      const y1 = Math.max(
        pocket.y + pocket.h,
        child.y + child.h + T(POCKET_PAD),
      );
      Object.assign(pocket, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    // Its name's plate starts 10px in; its letters end 6px before the
    // plate does; keep 8px past them.
    const short = pocket.labelBox.w + 10 - 6 + 8 - pocket.w;
    if (short > 0) {
      pocket.x -= short / 2;
      pocket.w += short;
    }
    pocket.labelBox = { ...pocket.labelBox, x: pocket.x + 10, y: pocket.y + 8 };
  }

  return { tiles, pockets };
}

/** A carving's channels, ending just short of the (carved) keys they reach. */
export function carveChannels(
  layout: CarvedLayout,
  tiles: readonly CarvedTile[],
  scale: number,
): CarvedGroove[] {
  const L = (value: number) => value * scale;
  const tileById = new Map(tiles.map((tile) => [tile.id, tile]));
  const grooves: CarvedGroove[] = [];
  for (const edge of layout.edges) {
    const scaled = pathCorners(edge.d).map(([x, y]): Point => [L(x), L(y)]);
    if (scaled.length < 2) continue;
    const points = endAtTile(scaled, tileById.get(edge.to));
    const a = points[points.length - 2]!;
    const b = points[points.length - 1]!;
    grooves.push({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      d: roundedPath(points),
      dashed: Boolean(edge.dashed),
      tip: {
        x: b[0],
        y: b[1],
        angle: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
      },
    });
  }
  return grooves;
}
