import {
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
  layout: CarvedLayout,
  scale: number,
  measure: Measure,
): CarvedGeometry {
  const carved = wrapFiles(
    alignRows(dropEmptyGroups(carveLayout(layout, { scale, measure }))),
    measure,
  );
  const { geometry: unsettled, lifted } = liftStrayLabels(carved);
  const restored = restoreLabels(unsettled, layout, measure);
  // A stray label with nowhere better to go keeps its first spot.
  const placed = new Set(restored.labels.map((label) => label.id));
  const kept = lifted.filter((label) => !placed.has(label.id));
  return clearGroupNames(
    kept.length
      ? { ...restored, labels: [...restored.labels, ...kept] }
      : restored,
  );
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

/**
 * A file name too long for its key runs onto a second line instead of
 * being cut short, where the key can grow down into free room (no key,
 * label or group name below it). Channels arriving from below meet the
 * key's new edge; its group grows to keep it.
 */
export function wrapFiles(
  geometry: CarvedGeometry,
  measure: Measure,
): CarvedGeometry {
  const text = measure.size ?? 1;
  const fileLine = FILE_LINE * text;
  const grown = new Map<string, number>();
  const tiles = geometry.tiles.map((tile) => ({ ...tile }));
  const others: Rect[] = [
    ...geometry.labels,
    ...geometry.pockets.map((pocket) => pocket.labelBox),
  ];
  for (const tile of tiles) {
    if (tile.round || !tile.file) continue;
    const icon = tile.href && !tile.wrap ? FILE_ICON * text : 0;
    const room = tile.w - KEY_SIDES * text - icon;
    const need = measure(tile.file, "file");
    if (need <= room + 0.5 || need > room * 2) continue;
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
  if (!grown.size) return geometry;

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
  for (const box of [...tiles, ...pockets])
    bounds.y1 = Math.max(bounds.y1, box.y + box.h);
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
