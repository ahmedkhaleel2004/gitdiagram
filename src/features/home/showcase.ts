import {
  carveLayout,
  LABEL_H,
  LABEL_PAD,
  roundedPath,
  type CarvedGeometry,
  type CarvedGroove,
  type CarvedTile,
  type Measure,
  type Rect,
} from "~/components/e6/carved-geometry";
import { clearGroupNames } from "~/components/e6/group-names";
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
/** On a run across, a name between two bends keeps more of the line
 *  showing: short stubs either side read as brackets, not a channel. */
const ACROSS_ROOM = 24;
/** And this far from keys, other names and group names. */
const CLEARANCE = 4;
const STEP = 3;
/** A name set beside its channel keeps this far from the line. */
const BESIDE_GAP = 5;
/** …and at least this far from any other line on either side. */
const BESIDE_CLEAR = 18;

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
function dropClimbs(geometry: CarvedGeometry): CarvedGeometry {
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
function stretchRows(layout: CarvedLayout, factor: number): CarvedLayout {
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

/** Two groups side by side keep at least this much slab between their
 *  pockets (in the carving's pixels). */
const POCKET_GAP = 18;

/** The layout pulled apart sideways at each cut (keys and names keep their
 *  size; channels stretch across the cuts). */
function spreadColumns(
  layout: CarvedLayout,
  cuts: readonly { at: number; by: number }[],
): CarvedLayout {
  if (!cuts.length) return layout;
  const x = (value: number) =>
    value + cuts.reduce((sum, cut) => sum + (value >= cut.at ? cut.by : 0), 0);
  return {
    ...layout,
    nodes: layout.nodes.map((node) => ({
      ...node,
      x: x(node.x + node.w / 2) - node.w / 2,
    })),
    groups: layout.groups.map((group) => ({
      ...group,
      x: x(group.x),
      w: x(group.x + group.w) - x(group.x),
    })),
    edges: layout.edges.map((edge) => ({
      ...edge,
      d: pathCorners(edge.d)
        .map(([px, py], i) => `${i ? "L" : "M"}${x(px)},${py}`)
        .join(""),
    })),
    labels: layout.labels.map((label) => ({
      ...label,
      x: x(label.x + label.w / 2) - label.w / 2,
    })),
  };
}

/**
 * Where two groups that sit side by side in the layout came out of the
 * carving too close (their keys widened to fit their names), the cuts that
 * pull the layout's columns apart enough to leave POCKET_GAP between them.
 */
function crowdedColumns(
  geometry: CarvedGeometry,
  layout: CarvedLayout,
): { at: number; by: number }[] {
  const groups = new Map(layout.groups.map((group) => [group.id, group]));
  const cuts = new Map<number, number>();
  for (const p of geometry.pockets)
    for (const q of geometry.pockets) {
      const left = groups.get(p.id);
      const right = groups.get(q.id);
      if (!left || !right || p === q) continue;
      // Side by side in the layout: q starts right of p's end, their rows
      // overlap, and neither holds the other.
      if (right.x < left.x + left.w) continue;
      if (q.y >= p.y + p.h || p.y >= q.y + q.h) continue;
      const gap = q.x - (p.x + p.w);
      if (gap >= POCKET_GAP) continue;
      const at = (left.x + left.w + right.x) / 2;
      const by = (POCKET_GAP - gap) / geometry.scale;
      cuts.set(at, Math.max(cuts.get(at) ?? 0, by));
    }
  return [...cuts].map(([at, by]) => ({ at, by }));
}

/**
 * Every channel's name on a run of its own channel: where the carving put
 * it if that spot is clear, else the clear spot nearest the middle of its
 * longest run. A name with no clear spot is left out (and so, later, is
 * its channel).
 */
function placeNames(
  geometry: CarvedGeometry,
  layout: CarvedLayout,
  measure: Measure,
  /** Only on the drop into the part it names, for a channel that ends in
   *  one: the rows open for it before it settles anywhere else. */
  dropsOnly = false,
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
  // A name set beside its line keeps well clear of every other line, so it
  // can't be read as naming that one.
  // Asked of tens of thousands of spots: each run's box is worked out once.
  const runBoxes = [...runsOf].map(([id, runs]) => ({
    id,
    boxes: runs.map(({ a, b }) => ({
      x0: Math.min(a[0], b[0]),
      x1: Math.max(a[0], b[0]),
      y0: Math.min(a[1], b[1]),
      y1: Math.max(a[1], b[1]),
    })),
  }));
  const clear = (box: Rect, own: string, beside: boolean) => {
    for (const other of fixed) if (near(box, other, CLEARANCE)) return false;
    for (const other of placed) if (near(box, other, CLEARANCE)) return false;
    const { x, y, w, h } = grow(box, 2);
    const x0 = beside ? box.x - BESIDE_CLEAR : x;
    const x1 = x0 + (beside ? box.w + 2 * BESIDE_CLEAR : w);
    for (const { id, boxes } of runBoxes) {
      if (id === own) continue;
      for (const run of boxes)
        if (run.x1 > x0 && run.x0 < x1 && run.y1 > y && run.y0 < y + h)
          return false;
    }
    return !geometry.pockets.some(
      (pocket) => onRim(box, pocket) && !widened(geometry, pocket, box),
    );
  };

  // Names the carving placed first (they sit where the diagram meant),
  // then the rest; each lot shortest last run first (they have the least
  // room, and the names of a fan line up with theirs).
  const lastRun = (id: string) => {
    const run = runsOf.get(id)!.at(-1);
    return run
      ? Math.abs(run.b[0] - run.a[0]) + Math.abs(run.b[1] - run.a[1])
      : 0;
  };
  const order = [...geometry.grooves].sort((p, q) => {
    const pp = geometry.labels.some((label) => label.id === p.id) ? 0 : 1;
    const qq = geometry.labels.some((label) => label.id === q.id) ? 0 : 1;
    return pp - qq || lastRun(p.id) - lastRun(q.id);
  });
  const fromOf = new Map(geometry.grooves.map((g) => [g.id, g.from]));
  for (const groove of order) {
    const text = textOf.get(groove.id);
    if (!text) continue;
    const w = measure(text, "label") + LABEL_PAD;
    const was = geometry.labels.find((label) => label.id === groove.id);
    // The heights its fan's names already took.
    const level = placed
      .filter((other) => fromOf.get(other.id) === groove.from)
      .map((other) => other.y + other.h / 2);
    const spot = findSpot(
      groove,
      runsOf.get(groove.id)!,
      w,
      was,
      (box, beside) => clear(box, groove.id, beside),
      dropsOnly,
      level,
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

/** A name may hang this far past a side of the group it sits in: the
 *  group grows to hold it (and keeps this much room around it). */
const RIM_REACH = 48;
const RIM_PAD = 8;

/**
 * The group's pocket grown across to hold a name that hangs past one of
 * its sides (a name on a channel near the group's edge, wider than the
 * keys around it), or null when it can't: the name isn't level with the
 * group's inside, hangs too far, or the grown group would reach another
 * group or a key that isn't its own.
 */
function widened(
  geometry: CarvedGeometry,
  pocket: CarvedGeometry["pockets"][number],
  box: Rect,
): Rect | null {
  const top = pocket.labelBox.y + pocket.labelBox.h;
  if (box.y < top || box.y + box.h > pocket.y + pocket.h) return null;
  const x0 = Math.min(pocket.x, box.x - RIM_PAD);
  const x1 = Math.max(pocket.x + pocket.w, box.x + box.w + RIM_PAD);
  if (pocket.x - x0 > RIM_REACH || x1 - (pocket.x + pocket.w) > RIM_REACH)
    return null;
  // Only the strips it gains need to be free.
  const strips: Rect[] = [];
  if (x0 < pocket.x)
    strips.push({ x: x0, y: pocket.y, w: pocket.x - x0, h: pocket.h });
  if (x1 > pocket.x + pocket.w)
    strips.push({
      x: pocket.x + pocket.w,
      y: pocket.y,
      w: x1 - (pocket.x + pocket.w),
      h: pocket.h,
    });
  const inside = (other: Rect) =>
    other.x >= pocket.x &&
    other.y >= pocket.y &&
    other.x + other.w <= pocket.x + pocket.w &&
    other.y + other.h <= pocket.y + pocket.h;
  const crowded = strips.some(
    (strip) =>
      geometry.pockets.some(
        (other) =>
          other.id !== pocket.id &&
          !inside(other) &&
          near(strip, other, POCKET_GAP),
      ) ||
      geometry.tiles.some(
        (tile) => !pocket.members.includes(tile.id) && near(strip, tile, 8),
      ),
  );
  const grown = { x: x0, y: pocket.y, w: x1 - x0, h: pocket.h };
  return crowded ? null : grown;
}

/** Every group grown to hold the names that hang past its sides. */
function holdNames(geometry: CarvedGeometry): CarvedGeometry {
  let changed = false;
  const pockets = geometry.pockets.map((pocket) => {
    let grown: typeof pocket = pocket;
    for (const label of geometry.labels) {
      if (!onRim(label, grown)) continue;
      const room = widened(geometry, grown, label);
      if (!room) continue;
      grown = {
        ...grown,
        x: room.x,
        w: room.w,
        labelBox: { ...grown.labelBox, x: room.x + 10 },
      };
    }
    if (grown !== pocket) changed = true;
    return grown;
  });
  if (!changed) return geometry;
  const x0 = Math.min(geometry.bounds.x0, ...pockets.map((p) => p.x));
  const x1 = Math.max(geometry.bounds.x1, ...pockets.map((p) => p.x + p.w));
  return { ...geometry, pockets, bounds: { ...geometry.bounds, x0, x1 } };
}

function findSpot(
  groove: CarvedGroove,
  runs: Segment[],
  w: number,
  was: Rect | undefined,
  clear: (box: Rect, beside: boolean) => boolean,
  dropsOnly: boolean,
  /** Heights a name on a drop lines up with first (its fan's names). */
  level: readonly number[] = [],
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
      const room = along === 0 ? ACROSS_ROOM : END_ROOM;
      const from = lo + half + (tipAtLo ? TIP_ROOM : room);
      const to = hi - half - (tipAtHi ? TIP_ROOM : room);
      const fixedAt = run.a[1 - along]!;
      const onIt =
        centre !== null &&
        Math.abs(centre[1 - along]! - fixedAt) < 1 &&
        centre[along]! >= from &&
        centre[along]! <= to;
      // The drop into the part it names reads best.
      const drop = last && along === 1;
      return {
        along,
        from,
        to,
        lo,
        hi,
        fixedAt,
        onIt,
        drop,
        length: hi - lo,
      };
    })
    .filter((run) => run !== null)
    .sort(
      (p, q) =>
        Number(q.drop) - Number(p.drop) ||
        Number(q.onIt) - Number(p.onIt) ||
        q.length - p.length,
    );
  // On the run first (the channel stops either side of the name); failing
  // that, beside a downward run, just clear of its line.
  const drops = options.filter((run) => run.drop);
  const tries = dropsOnly && drops.length ? drops : options;
  for (const beside of dropsOnly && drops.length ? [0] : [0, 1, -1]) {
    for (const run of tries) {
      if (beside ? run.along !== 1 : run.from > run.to) continue;
      const middle =
        run.onIt && centre ? centre[run.along]! : (run.from + run.to) / 2;
      const x = run.fixedAt + beside * (w / 2 + BESIDE_GAP);
      // Beside the line, the name needn't leave the line showing at its
      // ends: it may sit anywhere along the run.
      const from = beside ? run.lo : run.from;
      const to = beside ? run.hi : run.to;
      const mid = beside ? (from + to) / 2 : middle;
      if (!beside && run.drop)
        for (const at of level) {
          if (at < from || at > to) continue;
          const spot = box(x, at);
          if (clear(spot, false)) return spot;
        }
      for (let step = 0; step <= to - from; step += STEP) {
        for (const at of step ? [mid + step, mid - step] : [mid]) {
          if (at < from || at > to) continue;
          const spot = run.along === 1 ? box(x, at) : box(at, run.fixedAt);
          if (clear(spot, beside !== 0)) return spot;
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
  options: {
    scale: number;
    stretch: number;
    measure: Measure;
    /** Only channels between these keys (the ones a crop shows): the
     *  rest can't crowd their names. */
    keys?: ReadonlySet<string>;
    /** Names go on the drops into the parts they name first, the rows
     *  opening for them, before anywhere else on their channels: tidier,
     *  but taller. */
    dropsFirst?: boolean;
  },
): CarvedGeometry {
  const { scale, stretch, measure, keys, dropsFirst = false } = options;
  let stretched = stretchRows(layout, stretch);
  const carve = () =>
    widenCutKeys(carveLayout(stretched, { scale, measure }), measure);
  let geometry = carve();
  // Groups side by side whose pockets met once their keys took their
  // names' width: pull those columns apart and carve again.
  for (let round = 0; round < 3; round++) {
    const cuts = crowdedColumns(geometry, stretched);
    if (!cuts.length) break;
    stretched = spreadColumns(stretched, cuts);
    geometry = carve();
  }
  let routed = dropClimbs(treeFans(geometry));
  if (keys)
    routed = {
      ...routed,
      grooves: routed.grooves.filter(
        (groove) => keys.has(groove.from) && keys.has(groove.to),
      ),
    };
  let named = placeNames(routed, stretched, measure, dropsFirst);
  // Where a name found no room, open the rows around its channel a little
  // and try again: only the gaps that need it grow.
  const tried = new Map<string, number>();
  for (let round = 0; round < MAX_OPENINGS; round++) {
    const placed = new Set(named.labels.map((label) => label.id));
    const texts = new Set(stretched.labels.map((label) => label.id));
    let opened: CarvedGeometry | null = null;
    for (const groove of named.grooves) {
      if (placed.has(groove.id) || !texts.has(groove.id)) continue;
      const tries = tried.get(groove.id) ?? 0;
      if (tries >= 2) continue;
      tried.set(groove.id, tries + 1);
      opened = openGap(named, groove);
      if (opened) break;
    }
    if (!opened) break;
    named = placeNames(opened, stretched, measure, dropsFirst);
  }
  // Names that found no room on their drops settle beside them, or on
  // another run of their channel.
  if (dropsFirst) named = placeNames(named, stretched, measure);
  // Channels still unnamed are left out; without them in the way, names
  // that found no room may now: place again until nothing changes.
  for (let round = 0; round < 3; round++) {
    const placed = new Set(named.labels.map((label) => label.id));
    if (named.grooves.every((groove) => placed.has(groove.id))) break;
    named = placeNames(
      {
        ...named,
        grooves: named.grooves.filter((groove) => placed.has(groove.id)),
      },
      stretched,
      measure,
    );
  }
  return holdNames(dropStranded(alignFans(levelKeys(untangle(named)))));
}

/**
 * A fan's names on one line. Once the keys are level, a name on the drop
 * into its part that sits off the height most of its fan's names share
 * (a straight drop is longer, so its middle is higher) moves to that
 * height, where its drop reaches and the spot is clear.
 */
export function alignFans(geometry: CarvedGeometry): CarvedGeometry {
  const grooves = new Map(geometry.grooves.map((g) => [g.id, g]));
  const drop = (name: Rect & { id: string }) => {
    const groove = grooves.get(name.id);
    const run = groove && segments(groove.d).at(-1);
    if (!run || !vertical(run)) return null;
    if (Math.abs(name.x + name.w / 2 - run.a[0]) > 1) return null;
    return { from: groove.from, run };
  };
  const middle = (name: Rect) => Math.round((name.y + name.h / 2) * 2) / 2;
  const labels = [...geometry.labels];
  let changed = false;
  for (let i = 0; i < labels.length; i++) {
    const name = labels[i]!;
    const mine = drop(name);
    if (!mine) continue;
    const counts = new Map<number, number>();
    for (const other of labels)
      if (other !== name && drop(other)?.from === mine.from)
        counts.set(middle(other), (counts.get(middle(other)) ?? 0) + 1);
    const [at, count] = [...counts].sort((p, q) => q[1] - p[1])[0] ?? [0, 0];
    if (count < 2 || Math.abs(at - middle(name)) < 1) continue;
    const lo = Math.min(mine.run.a[1], mine.run.b[1]);
    const hi = Math.max(mine.run.a[1], mine.run.b[1]);
    if (at < lo + name.h / 2 + END_ROOM || at > hi - name.h / 2 - TIP_ROOM)
      continue;
    const moved = { ...name, y: at - name.h / 2 };
    const clear =
      !geometry.tiles.some((tile) => near(moved, tile, CLEARANCE)) &&
      !labels.some(
        (other) => other !== name && near(moved, other, CLEARANCE),
      ) &&
      !geometry.grooves.some(
        (groove) =>
          groove.id !== name.id &&
          segments(groove.d).some((run) => runThrough(run, grow(moved, 2))),
      );
    if (!clear) continue;
    labels[i] = moved;
    changed = true;
  }
  return changed ? { ...geometry, labels } : geometry;
}

/** A part in no group whose channels were all left out would float on its
 *  own, joined to nothing: leave it out too (the bounds follow). */
function dropStranded(geometry: CarvedGeometry): CarvedGeometry {
  const joined = new Set(geometry.grooves.flatMap((g) => [g.from, g.to]));
  const grouped = new Set(geometry.pockets.flatMap((p) => p.members));
  const tiles = geometry.tiles.filter(
    (tile) => joined.has(tile.id) || grouped.has(tile.id),
  );
  if (tiles.length === geometry.tiles.length) return geometry;
  const boxes: Rect[] = [...tiles, ...geometry.pockets, ...geometry.labels];
  const corners = geometry.grooves.flatMap((g) => pathCorners(g.d));
  const xs = [
    ...boxes.flatMap((b) => [b.x, b.x + b.w]),
    ...corners.map((c) => c[0]),
  ];
  const ys = [
    ...boxes.flatMap((b) => [b.y, b.y + b.h]),
    ...corners.map((c) => c[1]),
  ];
  return {
    ...geometry,
    tiles,
    bounds: {
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs),
      y1: Math.max(...ys),
    },
  };
}

/** Keys whose tops are this close, side by side, stand on one row. */
const ROW_SLACK = 14;
/** A channel's run into or out of a moved key keeps at least this long. */
const MIN_RUN = 14;

/** The start (or end) of a channel's path, and the corner next to it. */
function pathEnd(d: string, at: "start" | "end") {
  const points = pathCorners(d);
  if (points.length < 2) return null;
  return at === "start"
    ? { point: points[0]!, next: points[1]! }
    : { point: points[points.length - 1]!, next: points[points.length - 2]! };
}

/** The path with its start (or end) moved to `y`. */
function movePathEnd(d: string, at: "start" | "end", y: number): string {
  const f = (n: number) => n.toFixed(1);
  if (at === "start")
    return d.replace(
      /^M(-?[\d.]+),(-?[\d.]+)/,
      (_, x: string) => `M${x},${f(y)}`,
    );
  return d.replace(
    /L(-?[\d.]+),(-?[\d.]+)$/,
    (_, x: string) => `L${x},${f(y)}`,
  );
}

/**
 * Keys on one row share one top edge. The carving grows each key around
 * its middle, so a key the diagram drew a little shorter (or one whose
 * name folds) stands a few pixels off its row. Once the channels and
 * their names are placed, each row's odd keys move to the top most of the
 * row already has (the higher one when it's even), their channels' ends
 * following. A key only moves where it stays clear of every name, key and
 * group edge, and its channels meet it straight from above or below:
 * otherwise it keeps its place.
 */
export function levelKeys(geometry: CarvedGeometry): CarvedGeometry {
  const keys = geometry.tiles.filter((tile) => !tile.round);
  const rows: CarvedTile[][] = [];
  for (const tile of [...keys].sort((p, q) => p.y - q.y)) {
    const row = rows.find((each) =>
      each.some(
        (other) =>
          Math.abs(other.y - tile.y) <= ROW_SLACK &&
          (other.x + other.w <= tile.x || tile.x + tile.w <= other.x),
      ),
    );
    if (row) row.push(tile);
    else rows.push([tile]);
  }
  const moved = new Map<string, number>();
  let grooves = geometry.grooves;
  for (const row of rows) {
    if (row.length < 2) continue;
    const counts = new Map<number, number>();
    for (const tile of row) {
      const top = Math.round(tile.y * 2) / 2;
      counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    const [top] = [...counts].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0]!;
    for (const tile of row) {
      const dy = top - tile.y;
      if (dy === 0) continue;
      const box = { ...tile, y: top };
      const others = geometry.tiles.filter((other) => other.id !== tile.id);
      if (others.some((other) => near(box, other, 8))) continue;
      if (geometry.labels.some((label) => near(box, label, CLEARANCE)))
        continue;
      const pocket = geometry.pockets.find((each) =>
        each.members.includes(tile.id),
      );
      if (
        pocket &&
        (box.y < pocket.labelBox.y + pocket.labelBox.h + 4 ||
          box.y + box.h > pocket.y + pocket.h - 6)
      )
        continue;
      // Every channel meeting it, re-cut to its new edge, or none moves.
      const next = new Map<string, CarvedGroove>();
      const ok = grooves.every((groove) => {
        const ends: ("start" | "end")[] = [];
        if (groove.from === tile.id) ends.push("start");
        if (groove.to === tile.id) ends.push("end");
        let d = groove.d;
        let tip = groove.tip;
        for (const at of ends) {
          const end = pathEnd(d, at);
          if (!end || Math.abs(end.point[0] - end.next[0]) >= 0.5) return false;
          const fromTop = end.next[1] < end.point[1];
          const y = fromTop
            ? box.y - (at === "end" ? TIP_GAP : 0)
            : box.y + box.h + (at === "end" ? TIP_GAP : 0);
          if (Math.abs(y - end.next[1]) < MIN_RUN) return false;
          d = movePathEnd(d, at, y);
          if (at === "end") tip = { ...tip, y };
        }
        if (ends.length) next.set(groove.id, { ...groove, d, tip });
        return true;
      });
      if (!ok) continue;
      grooves = grooves.map((groove) => next.get(groove.id) ?? groove);
      moved.set(tile.id, top);
    }
  }
  if (!moved.size) return geometry;
  return {
    ...geometry,
    tiles: geometry.tiles.map((tile) =>
      moved.has(tile.id) ? { ...tile, y: moved.get(tile.id)! } : tile,
    ),
    grooves,
  };
}

/** How many gaps a carving may open for names, at most. */
const MAX_OPENINGS = 6;
/** How long a downward run needs to be to carry a name on it. */
const NAMED_RUN = LABEL_H + END_ROOM + TIP_ROOM + 4;
const STAGGER = 2 * LABEL_H + 8;

/**
 * Pulls the rows apart across a channel's longest downward run, so that
 * run is long enough to carry its name: everything below a line through
 * the middle of the run moves down (groups the line crosses grow). Null
 * when the run is long enough already, or a key stands across the line.
 */
function openGap(
  geometry: CarvedGeometry,
  groove: CarvedGroove,
): CarvedGeometry | null {
  const runs = segments(groove.d).filter((run) => vertical(run));
  if (!runs.length) return null;
  const run = runs.reduce((best, each) =>
    Math.abs(each.b[1] - each.a[1]) > Math.abs(best.b[1] - best.a[1])
      ? each
      : best,
  );
  const length = Math.abs(run.b[1] - run.a[1]);
  // Long enough already but crowded by a neighbour's name at the same
  // height: one more name's height, so the two can sit staggered.
  const delta =
    length < NAMED_RUN
      ? Math.ceil(NAMED_RUN - length)
      : length < NAMED_RUN + STAGGER
        ? Math.ceil(NAMED_RUN + STAGGER - length)
        : 0;
  if (delta <= 0) return null;
  // Through the run's middle, or the free line nearest it: a taller key
  // in the row below can reach up past the middle of a short run.
  const top = Math.min(run.a[1], run.b[1]);
  const bottom = Math.max(run.a[1], run.b[1]);
  const free = (y: number) =>
    !geometry.tiles.some((tile) => tile.y < y && tile.y + tile.h > y);
  const middle = (top + bottom) / 2;
  let cut: number | null = null;
  for (let step = 0; step <= (bottom - top) / 2 - 1 && cut === null; step++)
    for (const y of step ? [middle - step, middle + step] : [middle])
      if (cut === null && free(y)) cut = y;
  if (cut === null) return null;
  const at = cut;
  const down = (y: number) => (y > at ? y + delta : y);
  const shiftPath = (d: string) =>
    d.replace(
      /(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g,
      (_, x: string, y: string) => `${x},${down(Number(y)).toFixed(1)}`,
    );
  return {
    ...geometry,
    tiles: geometry.tiles.map((tile) => ({ ...tile, y: down(tile.y) })),
    pockets: geometry.pockets.map((pocket) => ({
      ...pocket,
      y: down(pocket.y),
      h:
        pocket.y < at && pocket.y + pocket.h > at ? pocket.h + delta : pocket.h,
      labelBox: { ...pocket.labelBox, y: down(pocket.labelBox.y) },
    })),
    grooves: geometry.grooves.map((each) => ({
      ...each,
      d: shiftPath(each.d),
      tip: { ...each.tip, y: down(each.tip.y) },
    })),
    // Where the names were: the spots they look for first next time.
    labels: geometry.labels.map((label) => ({
      ...label,
      y: down(label.y + label.h / 2) - label.h / 2,
    })),
    bounds: { ...geometry.bounds, y1: geometry.bounds.y1 + delta },
  };
}

/**
 * Each group's name moved along its top edge off any channel on show that
 * runs in through it, as on the repository page (channels out of view
 * don't count: they would push a name off its corner for nothing).
 */
export function clearShownGroupNames(
  geometry: CarvedGeometry,
  hidden: ReadonlySet<string>,
): CarvedGeometry {
  const cleared = clearGroupNames({
    ...geometry,
    grooves: geometry.grooves.filter((groove) => !hidden.has(groove.id)),
    labels: geometry.labels.filter((label) => !hidden.has(label.id)),
  });
  return cleared.pockets === geometry.pockets
    ? geometry
    : { ...geometry, pockets: cleared.pockets };
}
