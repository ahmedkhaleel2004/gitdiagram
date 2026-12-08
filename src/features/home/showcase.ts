import {
  carveLayout,
  LABEL_H,
  LABEL_PAD,
  roundedPath,
  type CarvedGeometry,
  type CarvedGroove,
  type Measure,
  type Rect,
} from "~/components/e6/carved-geometry";
import {
  pathCorners,
  type CarvedLayout,
  type Point,
} from "~/features/diagram/carved-layout";

import { widenCutKeys } from "./frame";

/**
 * The home page's carving of an example: a showcase, so it reads at a
 * glance. Every channel it keeps is named, each name sits on a run of its
 * own channel (never across another one, never crowded off), and no two
 * channels cross. Rows can be pulled apart a little to make room for the
 * names. Pure, so it is tested without a browser.
 */

type Segment = { a: Point; b: Point };

/** A named channel's name keeps this much of its channel showing at each
 *  end of the run it sits on (more where the run ends in an arrowhead). */
const END_ROOM = 9;
const TIP_ROOM = 16;
/** And this far from keys, other names and group names. */
const CLEARANCE = 4;
const STEP = 3;
/** A name set beside its channel keeps this far from the line. */
const BESIDE_GAP = 5;

const vertical = ({ a, b }: Segment) => Math.abs(a[0] - b[0]) < 0.5;
const horizontal = ({ a, b }: Segment) => Math.abs(a[1] - b[1]) < 0.5;

function segments(d: string): Segment[] {
  const points = pathCorners(d);
  const out: Segment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.5) out.push({ a, b });
  }
  return out;
}

const near = (a: Rect, b: Rect, margin: number) =>
  a.x < b.x + b.w + margin &&
  b.x < a.x + a.w + margin &&
  a.y < b.y + b.h + margin &&
  b.y < a.y + a.h + margin;

/** Whether a straight run passes through a box. */
const runThrough = ({ a, b }: Segment, box: Rect) => {
  const x0 = Math.min(a[0], b[0]);
  const x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  const y1 = Math.max(a[1], b[1]);
  return x1 > box.x && x0 < box.x + box.w && y1 > box.y && y0 < box.y + box.h;
};

/** Two runs that cross (one across the other, not end to end, not along
 *  each other: channels that merge into one trunk don't cross). */
function cross(p: Segment, q: Segment): boolean {
  const [h, v] = horizontal(p) && vertical(q) ? [p, q] : [q, p];
  if (!(horizontal(h) && vertical(v))) return false;
  const y = h.a[1];
  const x = v.a[0];
  const hx0 = Math.min(h.a[0], h.b[0]);
  const hx1 = Math.max(h.a[0], h.b[0]);
  const vy0 = Math.min(v.a[1], v.b[1]);
  const vy1 = Math.max(v.a[1], v.b[1]);
  // Strictly inside both, with a little room: touching at a bend is a
  // shared corner, not a crossing.
  return x > hx0 + 1 && x < hx1 - 1 && y > vy0 + 1 && y < vy1 - 1;
}

/** Two runs side by side, closer than a channel's width apart: they read
 *  as one tangled line. Runs that coincide (a shared trunk) are fine. */
const TANGLE_GAP = 10;
function alongside(p: Segment, q: Segment): boolean {
  const axis = vertical(p) && vertical(q) ? 1 : 0;
  if (axis === 0 && !(horizontal(p) && horizontal(q))) return false;
  const gap = Math.abs(p.a[1 - axis]! - q.a[1 - axis]!);
  if (gap < 0.5 || gap >= TANGLE_GAP) return false;
  const overlap =
    Math.min(
      Math.max(p.a[axis]!, p.b[axis]!),
      Math.max(q.a[axis]!, q.b[axis]!),
    ) -
    Math.max(
      Math.min(p.a[axis]!, p.b[axis]!),
      Math.min(q.a[axis]!, q.b[axis]!),
    );
  return overlap > 4;
}

/** A channel that climbs back up against the flow a long way (a feedback
 *  loop drawn as a long rising line): on a crop it reads as a tangle. */
const LONG_CLIMB = 160;

/** Leaves out the channels that climb a long way back up the flow, before
 *  anything is named (they would only crowd the names that stay). */
export function dropClimbs(geometry: CarvedGeometry): CarvedGeometry {
  const tiles = new Map(geometry.tiles.map((tile) => [tile.id, tile]));
  const middle = (id: string) => {
    const tile = tiles.get(id);
    return tile ? tile.y + tile.h / 2 : 0;
  };
  const grooves = geometry.grooves.filter((groove) => {
    if (middle(groove.to) >= middle(groove.from) - 20) return true;
    const length = segments(groove.d).reduce(
      (sum, { a, b }) => sum + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]),
      0,
    );
    return length <= LONG_CLIMB;
  });
  return grooves.length === geometry.grooves.length
    ? geometry
    : { ...geometry, grooves };
}

/** The layout with its rows `factor` times as far apart (keys and names
 *  keep their size; channels stretch with the rows). */
export function stretchRows(
  layout: CarvedLayout,
  factor: number,
): CarvedLayout {
  if (factor === 1) return layout;
  const y = (value: number) => value * factor;
  return {
    ...layout,
    nodes: layout.nodes.map((node) => ({
      ...node,
      y: y(node.y + node.h / 2) - node.h / 2,
    })),
    groups: layout.groups.map((group) => ({
      ...group,
      y: y(group.y),
      h: group.h * factor,
    })),
    edges: layout.edges.map((edge) => ({
      ...edge,
      d: pathCorners(edge.d)
        .map(([px, py], i) => `${i ? "L" : "M"}${px},${y(py)}`)
        .join(""),
    })),
    labels: layout.labels.map((label) => ({
      ...label,
      y: y(label.y + label.h / 2) - label.h / 2,
    })),
  };
}

/**
 * Every channel's name on a run of its own channel: where the carving put
 * it if that spot is clear, else the clear spot nearest the middle of its
 * longest run. A name with no clear spot is left out (and so, later, is
 * its channel).
 */
export function placeNames(
  geometry: CarvedGeometry,
  layout: CarvedLayout,
  measure: Measure,
): CarvedGeometry {
  const runsOf = new Map(
    geometry.grooves.map((groove) => [groove.id, segments(groove.d)]),
  );
  const textOf = new Map(layout.labels.map((label) => [label.id, label.text]));
  const placed: CarvedGeometry["labels"] = [];
  const fixed: Rect[] = [
    ...geometry.tiles,
    ...geometry.pockets.map((pocket) => pocket.labelBox),
  ];
  const clear = (box: Rect, own: string) =>
    !fixed.some((other) => near(box, other, CLEARANCE)) &&
    !placed.some((other) => near(box, other, CLEARANCE)) &&
    !geometry.pockets.some((pocket) => onRim(box, pocket)) &&
    ![...runsOf].some(
      ([id, runs]) =>
        id !== own && runs.some((run) => runThrough(run, grow(box, 2))),
    );

  // Names the carving placed first (they sit where the diagram meant),
  // then the rest, shortest channel first (they have the least room).
  const order = [...geometry.grooves].sort((p, q) => {
    const pp = geometry.labels.some((label) => label.id === p.id) ? 0 : 1;
    const qq = geometry.labels.some((label) => label.id === q.id) ? 0 : 1;
    return pp - qq;
  });
  for (const groove of order) {
    const text = textOf.get(groove.id);
    if (!text) continue;
    const w = measure(text, "label") + LABEL_PAD;
    const was = geometry.labels.find((label) => label.id === groove.id);
    const spot = findSpot(groove, runsOf.get(groove.id)!, w, was, (box) =>
      clear(box, groove.id),
    );
    if (spot) placed.push({ id: groove.id, text, ...spot });
  }
  return { ...geometry, labels: placed };
}

const grow = (box: Rect, by: number): Rect => ({
  x: box.x - by,
  y: box.y - by,
  w: box.w + by * 2,
  h: box.h + by * 2,
});

/** Partly inside a group and partly out: it reads as a collision. */
function onRim(box: Rect, group: Rect) {
  const touches = near(box, group, 0);
  const within =
    box.x >= group.x &&
    box.x + box.w <= group.x + group.w &&
    box.y >= group.y &&
    box.y + box.h <= group.y + group.h;
  return touches && !within;
}

function findSpot(
  groove: CarvedGroove,
  runs: Segment[],
  w: number,
  was: Rect | undefined,
  clear: (box: Rect) => boolean,
): Rect | null {
  const box = (cx: number, cy: number): Rect => ({
    x: cx - w / 2,
    y: cy - LABEL_H / 2,
    w,
    h: LABEL_H,
  });
  const centre = was ? ([was.x + was.w / 2, was.y + was.h / 2] as const) : null;
  const options = runs
    .map((run, index) => {
      const along = vertical(run) ? 1 : 0;
      if (!vertical(run) && !horizontal(run)) return null;
      // The name's own extent along the run.
      const half = along === 1 ? LABEL_H / 2 : w / 2;
      const last = index === runs.length - 1;
      const lo = Math.min(run.a[along], run.b[along]);
      const hi = Math.max(run.a[along], run.b[along]);
      // Which end is the arrowhead's.
      const tipAtHi = last && run.b[along] > run.a[along];
      const tipAtLo = last && !tipAtHi;
      const from = lo + half + (tipAtLo ? TIP_ROOM : END_ROOM);
      const to = hi - half - (tipAtHi ? TIP_ROOM : END_ROOM);
      const fixedAt = run.a[1 - along]!;
      const onIt =
        centre !== null &&
        Math.abs(centre[1 - along]! - fixedAt) < 1 &&
        centre[along]! >= from &&
        centre[along]! <= to;
      return { along, from, to, lo, hi, fixedAt, onIt, length: hi - lo };
    })
    .filter((run) => run !== null)
    .sort((p, q) => Number(q.onIt) - Number(p.onIt) || q.length - p.length);
  // On the run first (the channel stops either side of the name); failing
  // that, beside a downward run, just clear of its line.
  for (const beside of [0, 1, -1]) {
    for (const run of options) {
      if (beside ? run.along !== 1 : run.from > run.to) continue;
      const middle =
        run.onIt && centre ? centre[run.along]! : (run.from + run.to) / 2;
      const x = run.fixedAt + beside * (w / 2 + BESIDE_GAP);
      // Beside the line, the name needn't leave the line showing at its
      // ends: it may sit anywhere along the run.
      const from = beside ? run.lo : run.from;
      const to = beside ? run.hi : run.to;
      const mid = beside ? (from + to) / 2 : middle;
      for (let step = 0; step <= to - from; step += STEP) {
        for (const at of step ? [mid + step, mid - step] : [mid]) {
          if (at < from || at > to) continue;
          const spot = run.along === 1 ? box(x, at) : box(at, run.fixedAt);
          if (clear(spot)) return spot;
        }
      }
    }
  }
  return null;
}

/**
 * Only named channels, and none crossing another: the channel crossing
 * the most others goes first (the longer one when even), until none cross.
 */
export function untangle(geometry: CarvedGeometry): CarvedGeometry {
  const named = new Set(geometry.labels.map((label) => label.id));
  const runs = new Map(geometry.grooves.map((g) => [g.id, segments(g.d)]));
  const length = (id: string) =>
    runs
      .get(id)!
      .reduce(
        (sum, { a, b }) => sum + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]),
        0,
      );
  let grooves = geometry.grooves.filter((groove) => named.has(groove.id));
  for (;;) {
    const crossings = new Map(grooves.map((g) => [g.id, 0]));
    for (let i = 0; i < grooves.length; i++) {
      for (let j = i + 1; j < grooves.length; j++) {
        const p = grooves[i]!;
        const q = grooves[j]!;
        const hit = runs
          .get(p.id)!
          .some((r) =>
            runs.get(q.id)!.some((s) => cross(r, s) || alongside(r, s)),
          );
        if (!hit) continue;
        crossings.set(p.id, crossings.get(p.id)! + 1);
        crossings.set(q.id, crossings.get(q.id)! + 1);
      }
    }
    const worst = [...crossings]
      .filter(([, count]) => count > 0)
      .sort((p, q) => q[1] - p[1] || length(q[0]) - length(p[0]))[0];
    if (!worst) break;
    grooves = grooves.filter((groove) => groove.id !== worst[0]);
  }
  const kept = new Set(grooves.map((groove) => groove.id));
  return {
    ...geometry,
    grooves,
    labels: geometry.labels.filter((label) => kept.has(label.id)),
  };
}

/** How far under a part its branches split, and short of a key a channel
 *  ends (carved-geometry's TIP_GAP). */
const SPLIT = 16;
/** A landing this close to straight under its sender becomes straight. */
const STRAIGHT_PULL = 24;
const TIP_GAP = 3;

/**
 * Channels down to a part below draw as trees: down a little from the
 * part that sends, along one shared line, then straight down into the part
 * that receives, so each channel ends in a drop of its own (where its name
 * goes) instead of a ribbon of near-parallel lines. A part that receives
 * several spreads their drops across its top. A channel that would pass
 * through another key keeps its own route.
 */
export function treeFans(geometry: CarvedGeometry): CarvedGeometry {
  const tiles = new Map(geometry.tiles.map((tile) => [tile.id, tile]));
  const down = geometry.grooves.filter((groove) => {
    const source = tiles.get(groove.from);
    const target = tiles.get(groove.to);
    return (
      source &&
      target &&
      !target.round &&
      target.y > source.y + source.h + SPLIT + 24
    );
  });
  // Where each channel lands on its part: spread across the top, in the
  // order the senders stand.
  const landing = new Map<string, number>();
  const byTarget = new Map<string, CarvedGroove[]>();
  for (const groove of down)
    byTarget.set(groove.to, [...(byTarget.get(groove.to) ?? []), groove]);
  const centreX = (id: string) => {
    const tile = tiles.get(id)!;
    return tile.x + tile.w / 2;
  };
  for (const [to, arrivals] of byTarget) {
    const target = tiles.get(to)!;
    arrivals
      .sort((p, q) => centreX(p.from) - centreX(q.from))
      .forEach((groove, i) =>
        landing.set(
          groove.id,
          arrivals.length === 1
            ? target.x + target.w / 2
            : target.x + (target.w * (i + 1)) / (arrivals.length + 1),
        ),
      );
  }
  const rerouted = new Map<string, CarvedGroove>();
  for (const groove of down) {
    const source = tiles.get(groove.from)!;
    const bottom = source.y + source.h;
    const sx = source.x + source.w / 2;
    const split = bottom + SPLIT;
    // Straight down when the part that sends stands over this spot.
    const target = tiles.get(groove.to)!;
    const slot = landing.get(groove.id)!;
    const tx =
      Math.abs(slot - sx) < STRAIGHT_PULL &&
      sx > target.x + 14 &&
      sx < target.x + target.w - 14
        ? sx
        : slot;
    const end = target.y - TIP_GAP;
    const points: Point[] =
      Math.abs(tx - sx) < 1
        ? [
            [sx, bottom],
            [sx, end],
          ]
        : [
            [sx, bottom],
            [sx, split],
            [tx, split],
            [tx, end],
          ];
    const runs = points.slice(1).map((b, i): Segment => ({ a: points[i]!, b }));
    const blocked = geometry.tiles.some(
      (tile) =>
        tile.id !== groove.from &&
        tile.id !== groove.to &&
        runs.some((run) => runThrough(run, grow(tile, 2))),
    );
    if (blocked) continue;
    rerouted.set(groove.id, {
      ...groove,
      d: roundedPath(points),
      tip: { x: tx, y: end, angle: 90 },
    });
  }
  if (!rerouted.size) return geometry;
  return {
    ...geometry,
    grooves: geometry.grooves.map(
      (groove) => rerouted.get(groove.id) ?? groove,
    ),
  };
}

/** The home page's carving of `layout` at a scale, rows pulled apart by
 *  `stretch`: named, uncrossed channels only. */
export function carveShowcase(
  layout: CarvedLayout,
  options: { scale: number; stretch: number; measure: Measure },
): CarvedGeometry {
  const { scale, stretch, measure } = options;
  const stretched = stretchRows(layout, stretch);
  const geometry = widenCutKeys(
    carveLayout(stretched, { scale, measure }),
    measure,
  );
  return untangle(
    placeNames(dropClimbs(treeFans(geometry)), stretched, measure),
  );
}
