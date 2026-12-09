import {
  carveChannels,
  carveKeys,
  carveLayout,
  roundedPath,
  type CarvedGeometry,
  type Measure,
  type Rect,
} from "~/components/e6/carved-geometry";
import {
  pathCorners,
  type CarvedLayout,
  type Point,
} from "~/features/diagram/carved-layout";

/*
 * Small corrections to a diagram's layout for the repository page's viewer
 * (mermaid-diagram.tsx). Pure, so they are tested on their own.
 */

type Segment = { a: Point; b: Point };

/** A connection's straight runs, longer than `min`. */
function segmentsOf(d: string, min = 1): Segment[] {
  const points = pathCorners(d);
  const out: Segment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > min) out.push({ a, b });
  }
  return out;
}

const vertical = ({ a, b }: Segment) => Math.abs(a[0] - b[0]) < 0.5;
const horizontal = ({ a, b }: Segment) => Math.abs(a[1] - b[1]) < 0.5;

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

const crosses = (segment: Segment, box: Rect) => {
  const x0 = Math.min(segment.a[0], segment.b[0]);
  const x1 = Math.max(segment.a[0], segment.b[0]);
  const y0 = Math.min(segment.a[1], segment.b[1]);
  const y1 = Math.max(segment.a[1], segment.b[1]);
  return x1 > box.x && x0 < box.x + box.w && y1 > box.y && y0 < box.y + box.h;
};

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// Room kept between a group's name and a channel beside it.
const NAME_CLEARANCE = 6;
// How far in from its group's edges a name may sit, and how far along.
const NAME_INSET = 10;
const NAME_REACH = 220;

/**
 * Moves a group's engraved name along the group's top edge, off any channel
 * that runs into the group through it (its cut would otherwise stop around
 * the name, leaving the channel broken). The leftmost clear place wins; a
 * name with none stays where it was.
 */
export function clearGroupNames(geometry: CarvedGeometry): CarvedGeometry {
  const runs = geometry.grooves.flatMap((groove) => segmentsOf(groove.d));
  let moved = false;
  const pockets = geometry.pockets.map((pocket) => {
    const { labelBox } = pocket;
    const blocked = (x: number) => {
      const box = {
        x: x - NAME_CLEARANCE,
        y: labelBox.y,
        w: labelBox.w + NAME_CLEARANCE * 2,
        h: labelBox.h,
      };
      return (
        runs.some((run) => crosses(run, box)) ||
        geometry.labels.some((label) => overlaps(label, box)) ||
        geometry.pockets.some(
          (other) => other !== pocket && overlaps(other.labelBox, box),
        )
      );
    };
    if (!blocked(labelBox.x)) return pocket;
    // Near the group's corner, where a name is looked for: past that it
    // reads as a stray label, so it stays put (its channel cut around it).
    const last = Math.min(
      pocket.x + pocket.w - NAME_INSET - labelBox.w,
      pocket.x + NAME_INSET + Math.max(NAME_REACH, labelBox.w),
    );
    for (let x = pocket.x + NAME_INSET; x <= last; x += 2) {
      if (blocked(x)) continue;
      moved = true;
      return { ...pocket, labelBox: { ...labelBox, x } };
    }
    return pocket;
  });
  return moved ? { ...geometry, pockets } : geometry;
}

// Room kept around the keys the opening window frames.
const WINDOW_MARGIN = 24;

/**
 * Where a diagram too big to read whole opens: the top-left corner, in the
 * drawing's own pixels (`geometry.bounds` less `pad` at its top-left), of a
 * `width` × `height` window that holds the diagram's entry (its first key,
 * where the flow starts) and as many other keys whole as it can, centred
 * on them.
 */
export function openingWindow(
  geometry: Pick<CarvedGeometry, "tiles" | "bounds">,
  pad: number,
  width: number,
  height: number,
): { x: number; y: number } {
  const { bounds } = geometry;
  const canvasW = bounds.x1 - bounds.x0 + pad * 2;
  const canvasH = bounds.y1 - bounds.y0 + pad * 2;
  const keys = geometry.tiles.map((tile) => ({
    x0: tile.x - bounds.x0 + pad,
    y0: tile.y - bounds.y0 + pad,
    x1: tile.x + tile.w - bounds.x0 + pad,
    y1: tile.y + tile.h - bounds.y0 + pad,
    depth: tile.depth,
  }));
  const clampTo = (value: number, room: number, size: number) =>
    size >= room
      ? (room - size) / 2
      : Math.min(Math.max(value, 0), room - size);
  const entry = [...keys].sort(
    (a, b) => a.depth - b.depth || a.y0 - b.y0 || a.x0 - b.x0,
  )[0];
  if (!entry) return { x: clampTo(0, canvasW, width), y: 0 };

  // From the top, unless the entry sits lower than the window reaches.
  const y = clampTo(
    entry.y1 + WINDOW_MARGIN > height ? entry.y0 - height / 3 : 0,
    canvasH,
    height,
  );
  const inside = (x: number) =>
    keys.filter(
      (key) =>
        key.x0 >= x &&
        key.x1 <= x + width &&
        key.y0 >= y &&
        key.y1 <= y + height,
    );
  const holdsEntry = (x: number) =>
    entry.x0 >= x - 0.5 && entry.x1 <= x + width + 0.5;
  const candidates = [
    (entry.x0 + entry.x1 - width) / 2,
    ...keys.flatMap((key) => [
      key.x0 - WINDOW_MARGIN,
      key.x1 + WINDOW_MARGIN - width,
    ]),
  ]
    .map((x) => clampTo(x, canvasW, width))
    .filter(holdsEntry);
  let best = candidates[0] ?? clampTo(entry.x0, canvasW, width);
  let most = inside(best).length;
  for (const x of candidates) {
    const count = inside(x).length;
    if (count > most) {
      best = x;
      most = count;
    }
  }
  // Centred on the keys it holds.
  const held = inside(best);
  if (held.length) {
    const left = Math.min(...held.map((key) => key.x0));
    const right = Math.max(...held.map((key) => key.x1));
    best = clampTo(left - (width - (right - left)) / 2, canvasW, width);
  }
  // Its sides in the gaps between keys where they can be: a key cut in
  // half at the edge looks like a mistake, not like more to pan to.
  const level = keys.filter((key) => key.y1 > y && key.y0 < y + height);
  const cuts = (x: number) =>
    level.filter(
      (key) =>
        (key.x0 < x && key.x1 > x) ||
        (key.x0 < x + width && key.x1 > x + width),
    ).length;
  const centred = best;
  const nudges = level
    .flatMap((key) => [
      key.x1 + WINDOW_MARGIN / 2,
      key.x0 - WINDOW_MARGIN / 2,
      key.x0 - WINDOW_MARGIN / 2 - width,
      key.x1 + WINDOW_MARGIN / 2 - width,
    ])
    .map((x) => clampTo(x, canvasW, width))
    .filter((x) => holdsEntry(x) && Math.abs(x - centred) <= width / 4);
  let fewest = cuts(best);
  for (const x of nudges) {
    const count = cuts(x);
    if (
      count < fewest ||
      (count === fewest && Math.abs(x - centred) < Math.abs(best - centred))
    ) {
      best = x;
      fewest = count;
    }
  }
  return { x: best, y };
}

// Keep in step with carved-geometry.ts (a label's padding and height, at
// the standard text size: both grow with the text).
const LABEL_PAD = 14;
const LABEL_H = 17;
// A stamped label keeps this far from its channel's ends.
const LABEL_END_ROOM = 12;
const LABEL_STEP = 6;
const LABEL_REACH = 72;
const LABEL_TRUNK_REACH = 18;

const overlapsWithin = (a: Rect, b: Rect, margin = 2) =>
  !(
    a.x + a.w < b.x - margin ||
    a.x > b.x + b.w + margin ||
    a.y + a.h < b.y - margin ||
    a.y > b.y + b.h + margin
  );

/**
 * The carving leaves out a connection's label where its spot (Mermaid's)
 * runs into a key or another label. Slides each one along its own channel
 * instead, nearest spot first, so the diagram keeps every label it can at a
 * tighter spacing.
 */
export function restoreLabels(
  geometry: CarvedGeometry,
  layout: CarvedLayout,
  measure: Measure,
): CarvedGeometry {
  const placed = new Set(geometry.labels.map((label) => label.id));
  const missing = layout.labels.filter((label) => !placed.has(label.id));
  if (!missing.length) return geometry;
  const { scale } = geometry;
  const text = measure.size ?? 1;
  const labelH = LABEL_H * text;
  const labels = [...geometry.labels];
  const taken: Rect[] = [
    ...geometry.tiles,
    ...geometry.pockets.map((pocket) => pocket.labelBox),
    ...labels,
  ];
  // Runs other channels share (merged trunks): a label there would name
  // all of them.
  const others = (id: string) =>
    geometry.grooves
      .filter((groove) => groove.id !== id)
      .flatMap((groove) => segmentsOf(groove.d));
  const span = (run: Segment, axis: 0 | 1) =>
    [
      Math.min(run.a[axis], run.b[axis]),
      Math.max(run.a[axis], run.b[axis]),
    ] as const;
  const shared = (run: Segment, against: Segment[]) =>
    against.some((other) => {
      const axis = vertical(run) && vertical(other) ? 1 : 0;
      if (axis === 0 && !(horizontal(run) && horizontal(other))) return false;
      if (Math.abs(run.a[1 - axis]! - other.a[1 - axis]!) >= 1.5) return false;
      const [a0, a1] = span(run, axis);
      const [b0, b1] = span(other, axis);
      return Math.min(a1, b1) - Math.max(a0, b0) > 4;
    });
  for (const label of missing) {
    const groove = geometry.grooves.find((each) => each.id === label.id);
    if (!groove) continue;
    const rest = others(groove.id);
    const mine = segmentsOf(groove.d);
    // Other channels' runs, less the trunks this one shares.
    const crossing = rest.filter(
      (run) => !mine.some((own) => sameLine(own, run)),
    );
    const w = measure(label.text, "label") + LABEL_PAD * text;
    const home: Point = [
      (label.x + label.w / 2) * scale,
      (label.y + label.h / 2) * scale,
    ];
    // Its channel's own runs: the one it sat on first, then from its end
    // (by the part it names) back.
    const runs = segmentsOf(groove.d, LABEL_END_ROOM * 2)
      .map((run, index) => ({ run, index, trunk: shared(run, rest) }))
      .map(({ run, index, trunk }) => {
        const along = vertical(run) ? 1 : 0;
        const lo = Math.min(run.a[along], run.b[along]) + LABEL_END_ROOM;
        const hi = Math.max(run.a[along], run.b[along]) - LABEL_END_ROOM;
        const fixed = run.a[1 - along]!;
        const onIt =
          Math.abs(home[1 - along]! - fixed) < 4 &&
          home[along]! >= lo &&
          home[along]! <= hi;
        // On a shared trunk it stays right by the spot Mermaid gave it,
        // where its own branch leaves.
        const reach = trunk ? LABEL_TRUNK_REACH : LABEL_REACH;
        return { along, lo, hi, fixed, onIt, index, reach, trunk };
      })
      .filter((run) => run.onIt || !run.trunk)
      .sort((a, b) => Number(b.onIt) - Number(a.onIt) || b.index - a.index);
    const spot = (cx: number, cy: number): Rect => ({
      x: cx - w / 2,
      y: cy - labelH / 2,
      w,
      h: labelH,
    });
    let found: Rect | null = null;
    for (const run of runs) {
      const middle = run.onIt ? home[run.along]! : (run.lo + run.hi) / 2;
      for (let step = 0; step <= run.reach && !found; step += LABEL_STEP) {
        for (const at of step ? [middle + step, middle - step] : [middle]) {
          if (at < run.lo || at > run.hi) continue;
          const box =
            run.along === 1 ? spot(run.fixed, at) : spot(at, run.fixed);
          if (taken.some((other) => overlapsWithin(box, other))) continue;
          // Never over another connection's line: it would name that one.
          if (crossing.some((other) => runCrosses(other, box))) continue;
          found = box;
          break;
        }
      }
      if (found) break;
    }
    if (!found) continue;
    const stamped = { id: label.id, text: label.text, ...found };
    labels.push(stamped);
    taken.push(stamped);
  }
  if (labels.length === geometry.labels.length) return geometry;
  const bounds = { ...geometry.bounds };
  for (const label of labels) {
    bounds.x0 = Math.min(bounds.x0, label.x);
    bounds.y0 = Math.min(bounds.y0, label.y);
    bounds.x1 = Math.max(bounds.x1, label.x + label.w);
    bounds.y1 = Math.max(bounds.y1, label.y + label.h);
  }
  return { ...geometry, labels, bounds };
}

/**
 * The repository page's carving: the shared one, with keys of one row on
 * one top edge, every label it can keep on its own channel, and group
 * names off the channels.
 */
export function carveForViewer(
  given: CarvedLayout,
  scale: number,
  measure: Measure,
): CarvedGeometry {
  const layout = spreadGroups(given, scale, measure);
  const carved = wrapFiles(
    alignRows(dropEmptyGroups(carveLayout(layout, { scale, measure }))),
    measure,
  );
  const { geometry: unsettled, lifted } = liftStrayLabels(carved);
  const restored = restoreLabels(unsettled, layout, measure);
  // A stray label with nowhere better to go keeps its first spot, unless
  // that is on a key or another label: then it is left out.
  const placed = new Set(restored.labels.map((label) => label.id));
  const taken: Rect[] = [...restored.tiles, ...restored.labels];
  const kept: typeof lifted = [];
  for (const label of lifted) {
    if (placed.has(label.id)) continue;
    if (taken.some((other) => overlapsWithin(label, other, 0))) continue;
    kept.push(label);
    taken.push(label);
  }
  return clearGroupNames(
    kept.length
      ? { ...restored, labels: [...restored.labels, ...kept] }
      : restored,
  );
}

// How many times groups that run into each other are pulled apart.
const SPREAD_ROUNDS = 24;

/**
 * The layout with more room on one line through it: everything past `at`
 * on `axis` (0 across, 1 down) moves on by `by`; groups and channels that
 * cross the line stretch over it (channels stay square).
 */
function insertGap(
  layout: CarvedLayout,
  axis: 0 | 1,
  at: number,
  by: number,
): CarvedLayout {
  const move = (value: number) => (value >= at ? value + by : value);
  const pos = axis === 0 ? "x" : "y";
  const size = axis === 0 ? "w" : "h";
  const centred = <T extends { x: number; y: number; w: number; h: number }>(
    box: T,
  ): T =>
    box[pos] + box[size] / 2 >= at ? { ...box, [pos]: box[pos] + by } : box;
  return {
    ...layout,
    viewBox: { ...layout.viewBox, [size]: layout.viewBox[size] + by },
    nodes: layout.nodes.map(centred),
    labels: layout.labels.map(centred),
    groups: layout.groups.map((group) => {
      const start = move(group[pos]);
      const end = move(group[pos] + group[size]);
      return { ...group, [pos]: start, [size]: end - start };
    }),
    edges: layout.edges.map((edge) => ({
      ...edge,
      d: pathCorners(edge.d)
        .map((point, i) => {
          const [x, y] =
            axis === 0
              ? [move(point[0]), point[1]]
              : [point[0], move(point[1])];
          return `${i ? "L" : "M"}${x},${y}`;
        })
        .join(""),
    })),
  };
}

type Box = { x: number; y: number; w: number; h: number };

// A key's file needs, past the name itself: its sides and the ↗ beside a
// linked one (as wrapFiles counts them), and room kept from what is
// beside it.
const FILE_ROOM_GAP = 14;

function roomForFiles(
  layout: CarvedLayout,
  scale: number,
  measure: Measure,
  carved: Pick<CarvedGeometry, "tiles" | "pockets" | "grooves">,
): { at: number; by: number }[] {
  const lines = new Map<number, number>();
  const text = measure.size ?? 1;
  const sideways = new Set<string>();
  for (const groove of carved.grooves) {
    const points = pathCorners(groove.d);
    const level = (a?: Point, b?: Point) =>
      a && b && Math.abs(a[1] - b[1]) < 0.5 && Math.abs(a[0] - b[0]) > 0.5;
    if (level(points[points.length - 2], points[points.length - 1]))
      sideways.add(groove.to);
    if (level(points[0], points[1])) sideways.add(groove.from);
  }
  for (const [k, tile] of carved.tiles.entries()) {
    if (tile.round || !tile.file || sideways.has(tile.id)) continue;
    const icon = tile.href && !tile.wrap ? FILE_ICON * text : 0;
    const room = tile.w - KEY_SIDES * text - icon;
    // Room for its best break onto two lines (or for one, if shorter).
    const need = Math.min(
      measure(tile.file, "file"),
      twoLineRoom(tile.file, measure),
    );
    if (!(need < Infinity)) continue;
    if (need <= room + 0.5) continue;
    const half = (need - room + 1) / 2;
    const node = layout.nodes[k]!;
    // What is in the way on each side: the nearest key level with it, or
    // the edge of the innermost group around it.
    const level = carved.tiles.filter(
      (other) =>
        other !== tile &&
        other.y < tile.y + tile.h &&
        tile.y < other.y + other.h,
    );
    const around = carved.pockets
      .map((pocket, index) => ({ pocket, group: layout.groups[index]! }))
      .filter(({ pocket }) => pocket.members.includes(tile.id))
      .sort((a, b) => a.pocket.w - b.pocket.w)[0];
    const pad = POCKET_PAD * text;
    for (const side of [1, -1] as const) {
      const edge = side > 0 ? tile.x + tile.w : tile.x;
      const nodeEdge = side > 0 ? node.x + node.w : node.x;
      let room = Infinity;
      let at: number | null = null;
      for (const other of level) {
        const otherEdge = side > 0 ? other.x : other.x + other.w;
        const gap = (otherEdge - edge) * side;
        if (gap < 0 || gap >= room) continue;
        const otherNode = layout.nodes[carved.tiles.indexOf(other)]!;
        room = gap - FILE_ROOM_GAP * text;
        at =
          (nodeEdge + (side > 0 ? otherNode.x : otherNode.x + otherNode.w)) / 2;
      }
      if (around) {
        const wall =
          side > 0
            ? around.pocket.x + around.pocket.w - pad
            : around.pocket.x + pad;
        const gap = (wall - edge) * side;
        if (gap < room) {
          room = gap;
          const groupEdge =
            side > 0 ? around.group.x + around.group.w : around.group.x;
          at = (nodeEdge + groupEdge) / 2;
        }
      }
      if (at !== null && room < half) {
        const key = Math.round(at * 10) / 10;
        lines.set(key, Math.max(lines.get(key) ?? 0, (half - room) / scale));
      }
    }
  }
  return [...lines].map(([at, by]) => ({ at, by }));
}

/**
 * The room to open between two things that run into each other once
 * carved (`pa`, `pb`), on the line between them in the layout (`a`, `b`):
 * across or down, whichever needs less; null when they overlap in the
 * layout too.
 */
function gapBetween(
  a: Box,
  b: Box,
  pa: Box,
  pb: Box,
  scale: number,
): { axis: 0 | 1; at: number; by: number } | null {
  const options: { axis: 0 | 1; at: number; by: number }[] = [];
  for (const [first, second, carvedFirst, carvedSecond] of [
    [a, b, pa, pb],
    [b, a, pb, pa],
  ] as const) {
    if (first.x + first.w <= second.x)
      options.push({
        axis: 0,
        at: (first.x + first.w + second.x) / 2,
        by:
          (carvedFirst.x + carvedFirst.w + GROUP_GAP + 2 - carvedSecond.x) /
          scale,
      });
    if (first.y + first.h <= second.y)
      options.push({
        axis: 1,
        at: (first.y + first.h + second.y) / 2,
        by:
          (carvedFirst.y + carvedFirst.h + GROUP_GAP + 2 - carvedSecond.y) /
          scale,
      });
  }
  return (
    options.filter((option) => option.by > 0).sort((p, q) => p.by - q.by)[0] ??
    null
  );
}

/**
 * Keys keep their text's size at any spacing, so carved tight, groups that
 * sit side by side (or one over the other) can grow into each other, and
 * into keys beside them. Where they would, the layout gets more room on
 * the line between them, until every pair keeps GROUP_GAP apart (or
 * SPREAD_ROUNDS run out).
 */
function spreadGroups(
  layout: CarvedLayout,
  scale: number,
  measure: Measure,
): CarvedLayout {
  let current = layout;
  const nested = (outer: CarvedLayout["groups"][number], inner: typeof outer) =>
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.w <= outer.x + outer.w + 1 &&
    inner.y + inner.h <= outer.y + outer.h + 1;
  for (let round = 0; round < SPREAD_ROUNDS; round++) {
    // One carving of the keys per round serves every check below (it is
    // pure); only the file check needs the channels too.
    const carved = carveKeys(current, { scale, measure });
    const { pockets } = carved;
    let fix: { axis: 0 | 1; at: number; by: number } | null = null;
    for (let i = 0; i < pockets.length && !fix; i++) {
      for (let j = 0; j < pockets.length && !fix; j++) {
        if (i === j) continue;
        const a = current.groups[i]!;
        const b = current.groups[j]!;
        if (nested(a, b) || nested(b, a)) continue;
        const pa: Rect = pockets[i]!;
        const pb: Rect = pockets[j]!;
        const meets =
          pa.x < pb.x + pb.w + GROUP_GAP &&
          pb.x < pa.x + pa.w + GROUP_GAP &&
          pa.y < pb.y + pb.h + GROUP_GAP &&
          pb.y < pa.y + pa.h + GROUP_GAP;
        if (!meets) continue;
        fix = gapBetween(a, b, pa, pb, scale);
      }
    }
    // A key that is not a group's runs across its edge: the same, between
    // the key and the group.
    if (!fix) {
      for (let i = 0; i < carved.pockets.length && !fix; i++) {
        const group = current.groups[i]!;
        const pocket = carved.pockets[i]!;
        for (let k = 0; k < carved.tiles.length && !fix; k++) {
          const tile = carved.tiles[k]!;
          if (pocket.members.includes(tile.id)) continue;
          const node = current.nodes[k]!;
          if (!(
            tile.x < pocket.x + pocket.w + GROUP_GAP &&
            pocket.x < tile.x + tile.w + GROUP_GAP &&
            tile.y < pocket.y + pocket.h + GROUP_GAP &&
            pocket.y < tile.y + tile.h + GROUP_GAP
          ))
            continue;
          fix = gapBetween(group, node, pocket, tile, scale);
        }
      }
    }
    // A key too narrow for its file name, even broken after a / _ . or -,
    // with no free room beside it: the room it lacks, on the line between
    // it and what is in the way (a key level with it, its group's edge).
    if (!fix) {
      // Every key at once: the lines, rightmost first, keep their places.
      const lines = roomForFiles(current, scale, measure, {
        ...carved,
        grooves: carveChannels(current, carved.tiles, scale),
      });
      if (!lines.length) return current;
      for (const line of lines.sort((a, b) => b.at - a.at))
        current = insertGap(current, 0, line.at, line.by);
      continue;
    }
    if (!(fix.by > 0)) return current;
    current = insertGap(current, fix.axis, fix.at, fix.by);
  }
  return current;
}

// Keys whose middles are this close (in CSS pixels) share a row.
const ROW_SLACK = 12;

/**
 * Keys in one row of the flow share one top edge. carveLayout levels the
 * rows whose layout tops (or middles) match; this catches the rest, keys a
 * few pixels off their neighbours' row after they grew to their text. Each
 * row's odd ones move to the edge most of the row already has, and the
 * channels meeting them follow (their ends, and the run into them).
 */
export function alignRows(geometry: CarvedGeometry): CarvedGeometry {
  const tiles = geometry.tiles.map((tile) => ({ ...tile }));
  const middle = (tile: Rect) => tile.y + tile.h / 2;
  const rows: (typeof tiles)[] = [];
  for (const tile of [...tiles].sort((a, b) => middle(a) - middle(b))) {
    if (tile.round) continue;
    const row = rows.find((each) =>
      each.some(
        (other) =>
          Math.abs(middle(other) - middle(tile)) <= ROW_SLACK &&
          // Side by side, never one above the other.
          (other.x + other.w <= tile.x || tile.x + tile.w <= other.x),
      ),
    );
    if (row) row.push(tile);
    else rows.push([tile]);
  }
  const moved = new Map<string, number>();
  for (const row of rows) {
    if (row.length < 2) continue;
    // The top most of the row already has; of equals, the lower (as
    // carveLayout levels the rows it can tell from the layout itself).
    const counts = new Map<number, number>();
    for (const tile of row) {
      const top = Math.round(tile.y * 2) / 2;
      counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    const [edge] = [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || b[0] - a[0],
    )[0]!;
    for (const tile of row) {
      const dy = edge - tile.y;
      if (Math.abs(dy) < 0.25 || Math.abs(dy) > ROW_SLACK) continue;
      tile.y += dy;
      moved.set(tile.id, dy);
    }
  }
  if (!moved.size) return geometry;

  const byId = new Map(tiles.map((tile) => [tile.id, tile]));
  const grooves = geometry.grooves.map((groove) => {
    const into = moved.get(groove.to);
    const outOf = moved.get(groove.from);
    if (into === undefined && outOf === undefined) return groove;
    const points = pathCorners(groove.d);
    if (points.length < 2) return groove;
    let tip = groove.tip;
    if (into !== undefined) {
      const last = points.length - 1;
      const a = points[last - 1]!;
      const b = points[last]!;
      if (Math.abs(a[0] - b[0]) < 0.5) {
        // Into its top or foot: the end moves with the key.
        points[last] = [b[0], b[1] + into];
      } else if (last >= 2 && Math.abs(points[last - 2]![0] - a[0]) < 0.5) {
        // Into its side, after a drop: the last run moves with it.
        points[last - 1] = [a[0], a[1] + into];
        points[last] = [b[0], b[1] + into];
      }
      tip = { ...tip, y: points[last]![1] };
    }
    if (outOf !== undefined) {
      const a = points[0]!;
      const b = points[1]!;
      // A channel leaves from under the key: its start goes along.
      if (
        Math.abs(a[0] - b[0]) < 0.5 &&
        Math.abs(b[1] - a[1]) > Math.abs(outOf)
      )
        points[0] = [a[0], a[1] + outOf];
    }
    return { ...groove, d: roundedPath(points), tip };
  });
  // A label crowding a key that moved onto it steps aside with it.
  const labels = geometry.labels.map((label) => {
    for (const [id, dy] of moved) {
      const tile = byId.get(id)!;
      if (overlapsWithin(label, tile, 1)) return { ...label, y: label.y + dy };
    }
    return label;
  });
  const pockets = geometry.pockets.map((pocket) => {
    let { y, h } = pocket;
    for (const id of pocket.members) {
      const tile = byId.get(id);
      if (!tile || !moved.has(id)) continue;
      const bottom = Math.max(y + h, tile.y + tile.h + POCKET_PAD);
      y = Math.min(y, tile.y - POCKET_PAD - pocket.labelBox.h);
      h = bottom - y;
    }
    if (y === pocket.y && h === pocket.h) return pocket;
    // Its name stays at its top.
    const labelBox = {
      ...pocket.labelBox,
      y: pocket.labelBox.y + y - pocket.y,
    };
    return { ...pocket, y, h, labelBox };
  });
  const bounds = { ...geometry.bounds };
  for (const box of [...tiles, ...pockets, ...labels]) {
    bounds.y0 = Math.min(bounds.y0, box.y);
    bounds.y1 = Math.max(bounds.y1, box.y + box.h);
  }
  return { ...geometry, tiles, grooves, labels, pockets, bounds };
}

/** Whether a straight run passes through a box (shrunk by `inset`). */
function runCrosses(run: Segment, box: Rect, inset = 1.5) {
  return crosses(run, {
    x: box.x + inset,
    y: box.y + inset,
    w: box.w - inset * 2,
    h: box.h - inset * 2,
  });
}

/** Whether a point lies on a straight run (within `slack`). */
function onRun(run: Segment, [x, y]: Point, slack = 2.5) {
  const x0 = Math.min(run.a[0], run.b[0]) - slack;
  const x1 = Math.max(run.a[0], run.b[0]) + slack;
  const y0 = Math.min(run.a[1], run.b[1]) - slack;
  const y1 = Math.max(run.a[1], run.b[1]) + slack;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/**
 * Takes out the connection labels that are not stamped on their own
 * channel, or that another channel runs through: a label there names the
 * wrong line. restoreLabels() then finds each a spot on its own channel.
 */
export function liftStrayLabels(geometry: CarvedGeometry): {
  geometry: CarvedGeometry;
  lifted: CarvedGeometry["labels"];
} {
  const runs = new Map(
    geometry.grooves.map((groove) => [groove.id, segmentsOf(groove.d)]),
  );
  const lifted: CarvedGeometry["labels"] = [];
  const labels = geometry.labels.filter((label) => {
    const own = runs.get(label.id);
    if (!own) return true;
    const centre: Point = [label.x + label.w / 2, label.y + label.h / 2];
    const home = own.filter((run) => onRun(run, centre));
    const stray =
      !home.length ||
      [...runs].some(
        ([id, other]) =>
          id !== label.id &&
          other.some(
            (run) =>
              runCrosses(run, label) &&
              // A trunk it shares with its own channel is its line too.
              !home.some((mine) => sameLine(mine, run)),
          ),
      );
    if (stray) lifted.push(label);
    return !stray;
  });
  return lifted.length
    ? { geometry: { ...geometry, labels }, lifted }
    : { geometry, lifted };
}

/** Two runs along the same line (both level or both upright, on one axis). */
function sameLine(p: Segment, q: Segment) {
  if (vertical(p) && vertical(q)) return Math.abs(p.a[0] - q.a[0]) < 1.5;
  if (horizontal(p) && horizontal(q)) return Math.abs(p.a[1] - q.a[1]) < 1.5;
  return false;
}

// A key's sides (12px each) and the ↗ beside a linked file (9px + 5px
// gap); a file line is 13px tall: at the standard text size, growing with
// it. Keep in step with carved-diagram.module.css.
const KEY_SIDES = 24;
const FILE_ICON = 14;
const FILE_LINE = 13;
const POCKET_PAD = 14;
// A widened key keeps this far from the keys beside it.
const NEIGHBOUR_ROOM = 12;

/** Where a file name may break: after a `/`, `_`, `.` or `-`. */
const FILE_BREAK = /(?<=[/_.\-])/;

/**
 * The file name split onto two lines that each fit `room`, broken only
 * after a `/`, `_`, `.` or `-` (the latest such break the first line
 * holds, as the page breaks it); null when there is no such split.
 */
export function fileLines(
  file: string,
  room: number,
  measure: Measure,
): [string, string] | null {
  const parts = file.split(FILE_BREAK);
  let first = "";
  for (let i = 0; i < parts.length - 1; i++) {
    const next = first + parts[i];
    if (measure(next, "file") > room + 0.5) break;
    first = next;
  }
  if (!first) return null;
  const rest = file.slice(first.length);
  return measure(rest, "file") <= room + 0.5 ? [first, rest] : null;
}

/** The least room a file name needs on two lines broken after a `/`,
 *  `_`, `.` or `-` (Infinity when it has no such break). */
function twoLineRoom(file: string, measure: Measure): number {
  const parts = file.split(FILE_BREAK);
  let best = Infinity;
  let first = "";
  for (let i = 0; i < parts.length - 1; i++) {
    first += parts[i];
    best = Math.min(
      best,
      Math.max(
        measure(first, "file"),
        measure(file.slice(first.length), "file"),
      ),
    );
  }
  return best;
}

/**
 * A file name too long for its key: the key widens to hold it on one line
 * where the room beside it is free (no key, label, group edge or name in
 * the way, and its channels meeting it from above or below); otherwise it
 * runs onto a second line, broken only after a `/`, `_`, `.` or `-`, where
 * the key can grow down into free room (widening a little first, where it
 * can, for its best break). Channels arriving from below meet
 * the key's new edge; its group grows to keep it. A name with neither
 * stays on one line, cut short.
 */
export function wrapFiles(
  geometry: CarvedGeometry,
  measure: Measure,
): CarvedGeometry {
  const text = measure.size ?? 1;
  const fileLine = FILE_LINE * text;
  const gap = NEIGHBOUR_ROOM * text;
  const grown = new Map<string, number>();
  const tiles = geometry.tiles.map((tile) => ({ ...tile }));
  const others: Rect[] = [
    ...geometry.labels,
    ...geometry.pockets.map((pocket) => pocket.labelBox),
  ];
  // Keys a channel meets on a side: widening them would leave it short.
  const sideways = new Set<string>();
  for (const groove of geometry.grooves) {
    const points = pathCorners(groove.d);
    const level = (a?: Point, b?: Point) =>
      a && b && Math.abs(a[1] - b[1]) < 0.5 && Math.abs(a[0] - b[0]) > 0.5;
    if (level(points[points.length - 2], points[points.length - 1]))
      sideways.add(groove.to);
    if (level(points[0], points[1])) sideways.add(groove.from);
  }
  const free = (box: Rect, self: Rect) =>
    !tiles.some((other) => other !== self && overlapsWithin(box, other, gap)) &&
    !others.some((other) => overlapsWithin(box, other, 2)) &&
    geometry.pockets.every((pocket) => {
      const inside =
        self.x >= pocket.x - 0.5 &&
        self.x + self.w <= pocket.x + pocket.w + 0.5 &&
        self.y >= pocket.y - 0.5 &&
        self.y + self.h <= pocket.y + pocket.h + 0.5;
      const pad = POCKET_PAD * text;
      return inside
        ? box.x >= pocket.x + pad && box.x + box.w <= pocket.x + pocket.w - pad
        : !overlapsWithin(box, pocket, gap);
    });
  for (const tile of tiles) {
    if (tile.round || !tile.file) continue;
    const icon = tile.href && !tile.wrap ? FILE_ICON * text : 0;
    const room = tile.w - KEY_SIDES * text - icon;
    const need = measure(tile.file, "file");
    if (need <= room + 0.5) continue;
    const extra = need - room + 1;
    const wider = {
      x: tile.x - extra / 2,
      y: tile.y,
      w: tile.w + extra,
      h: tile.h,
    };
    if (!sideways.has(tile.id) && free(wider, tile)) {
      Object.assign(tile, { x: wider.x, w: wider.w });
      continue;
    }
    if (!fileLines(tile.file, room, measure)) {
      // Not on two lines as it is: a little wider, for its best break.
      const short = twoLineRoom(tile.file, measure) - room + 1;
      if (!(short < Infinity) || sideways.has(tile.id)) continue;
      const roomier = {
        x: tile.x - short / 2,
        y: tile.y,
        w: tile.w + short,
        h: tile.h,
      };
      if (!free(roomier, tile)) continue;
      Object.assign(tile, { x: roomier.x, w: roomier.w });
    }
    const below = {
      x: tile.x,
      y: tile.y + tile.h,
      w: tile.w,
      h: fileLine + 4,
    };
    if (
      tiles.some(
        (other) => other !== tile && overlapsWithin(below, other, 0),
      ) ||
      others.some((other) => overlapsWithin(below, other, 0))
    )
      continue;
    grown.set(tile.id, tile.y + tile.h);
    tile.h += fileLine;
    tile.fileWrap = true;
  }
  if (!grown.size && tiles.every((tile, i) => tile.w === geometry.tiles[i]!.w))
    return geometry;

  const grooves = geometry.grooves.map((groove) => {
    const bottom = grown.get(groove.to);
    // Only a channel arriving from below (pointing up) moves.
    if (bottom === undefined || groove.tip.y < bottom) return groove;
    const points = pathCorners(groove.d);
    const last = points[points.length - 1]!;
    points[points.length - 1] = [last[0], last[1] + fileLine];
    return {
      ...groove,
      d: roundedPath(points),
      tip: { ...groove.tip, y: groove.tip.y + fileLine },
    };
  });
  const byId = new Map(tiles.map((tile) => [tile.id, tile]));
  const pockets = geometry.pockets.map((pocket) => {
    let y1 = pocket.y + pocket.h;
    for (const id of pocket.members) {
      const tile = byId.get(id);
      if (tile?.fileWrap)
        y1 = Math.max(y1, tile.y + tile.h + POCKET_PAD * text);
    }
    return y1 === pocket.y + pocket.h
      ? pocket
      : { ...pocket, h: y1 - pocket.y };
  });
  const bounds = { ...geometry.bounds };
  for (const box of [...tiles, ...pockets]) {
    bounds.x0 = Math.min(bounds.x0, box.x);
    bounds.x1 = Math.max(bounds.x1, box.x + box.w);
    bounds.y1 = Math.max(bounds.y1, box.y + box.h);
  }
  return { ...geometry, tiles, grooves, pockets, bounds };
}

/**
 * A group with no parts (none of its own, no group inside it) draws as a
 * stray name over empty slab: it is left out.
 */
function dropEmptyGroups(geometry: CarvedGeometry): CarvedGeometry {
  const holds = (outer: Rect, inner: Rect) =>
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.w <= outer.x + outer.w + 1 &&
    inner.y + inner.h <= outer.y + outer.h + 1;
  const pockets = geometry.pockets.filter(
    (pocket) =>
      pocket.members.length > 0 ||
      geometry.pockets.some(
        (other) => other !== pocket && holds(pocket, other),
      ),
  );
  return pockets.length === geometry.pockets.length
    ? geometry
    : { ...geometry, pockets };
}

/**
 * The layout with its rows `factor` times as far apart: keys and names
 * keep their size, channels stretch with the rows. Carved at a tighter
 * spacing, a wide diagram comes out narrower and taller, and labels on
 * its upright channels keep their room.
 */
export function stretchRows(
  layout: CarvedLayout,
  factor: number,
): CarvedLayout {
  if (factor === 1) return layout;
  const y = (value: number) => value * factor;
  return {
    ...layout,
    viewBox: {
      ...layout.viewBox,
      y: y(layout.viewBox.y),
      h: y(layout.viewBox.h),
    },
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

// Sibling groups keep at least this far apart.
const GROUP_GAP = 6;

/**
 * Everything in a carving that runs into something else, counted: groups
 * that overlap (not one inside the other) or sit closer than GROUP_GAP, a
 * group's name outside its group or over a key, a label, or another group,
 * a key across a group's edge, keys on keys, labels on keys or on labels.
 * The viewer only shows a carving with none, when it has one.
 */
export function carvingFlaws(geometry: CarvedGeometry): number {
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const box = (r: Rect): Box => ({
    x0: r.x,
    y0: r.y,
    x1: r.x + r.w,
    y1: r.y + r.h,
  });
  const meets = (a: Box, b: Box, gap = 0) =>
    a.x0 < b.x1 + gap &&
    b.x0 < a.x1 + gap &&
    a.y0 < b.y1 + gap &&
    b.y0 < a.y1 + gap;
  const holds = (outer: Box, inner: Box, slack = 0.5) =>
    inner.x0 >= outer.x0 - slack &&
    inner.y0 >= outer.y0 - slack &&
    inner.x1 <= outer.x1 + slack &&
    inner.y1 <= outer.y1 + slack;
  const pockets = geometry.pockets.map((pocket) => ({
    area: box(pocket),
    // The name's letters, a little past them (its plate is 6px each side).
    name: {
      x0: pocket.labelBox.x + 4,
      y0: pocket.labelBox.y,
      x1: pocket.labelBox.x + pocket.labelBox.w - 4,
      y1: pocket.labelBox.y + pocket.labelBox.h,
    },
  }));
  const tiles = geometry.tiles.map(box);
  const labels = geometry.labels.map(box);
  let flaws = 0;
  pockets.forEach((a, i) => {
    pockets.slice(i + 1).forEach((b) => {
      if (holds(a.area, b.area) || holds(b.area, a.area)) return;
      if (meets(a.area, b.area, GROUP_GAP)) flaws++;
    });
    if (!holds(a.area, a.name, 1)) flaws++;
    for (const b of pockets)
      if (b !== a && !holds(b.area, a.area) && meets(a.name, b.area)) flaws++;
    flaws += tiles.filter((tile) => meets(a.name, tile, 2)).length;
    flaws += labels.filter((label) => meets(a.name, label, 1)).length;
  });
  for (const tile of tiles)
    for (const { area } of pockets)
      if (!holds(area, tile) && meets(tile, area, -0.5)) flaws++;
  tiles.forEach((a, i) => {
    flaws += tiles.slice(i + 1).filter((b) => meets(a, b, 2)).length;
  });
  labels.forEach((a, i) => {
    flaws += tiles.filter((tile) => meets(a, tile, -0.5)).length;
    flaws += labels.slice(i + 1).filter((b) => meets(a, b, -0.5)).length;
  });
  return flaws;
}
