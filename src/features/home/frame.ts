import type {
  CarvedGeometry,
  CarvedGroove,
  CarvedTile,
  Measure,
  Rect,
} from "~/components/e6/carved-geometry";

/**
 * Where to put a carved diagram inside the part of the slab it may use, so
 * the crop looks chosen: whole keys and whole groups only, every channel
 * ending in a key that shows, nothing cut by an edge or trailing off below.
 * Pure, so it is tested without a browser.
 */

export interface FrameArea {
  /** The usable strip, in the relief's pixels. Nothing shows outside it. */
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Frame {
  tx: number;
  ty: number;
}

export interface ScoredFrame extends Frame {
  /** How good the crop is: about ten per whole key shown. */
  score: number;
  /** What is out of view at this offset. */
  hidden: Set<string>;
}

const CUT_KEY_COST = 15;
/** A key whose file name had to be cut short ("input-element…"): the home
 *  page is a showcase, so a crop avoids it unless nothing else fits. */
const CUT_SHORT_COST = 24;
/** A channel name lying across a group's rim: worse than losing a key. */
const RIM_LABEL_COST = 25;
/** A channel on show, and a key on show with none of its channels. */
const CHANNEL_WORTH = 3;
const LONE_KEY_COST = 14;
/** What showing the chosen group is worth: more than any shrink costs. */
const FOCUS_BONUS = 150;
/** A phone shows a handful of keys, big enough to read. */
const PHONE_KEYS = 5;
/** A file line's padding inside its key (carved-geometry's FOLDED_FILE_PAD),
 *  and a name's (TILE_PAD). */
const FILE_ROOM = 26;
const TITLE_ROOM = 26;

/** A key that had to cut its file line or a word of its name short: it
 *  reads poorly, so crops avoid it. */
function cutShort(tile: CarvedTile, measure: Measure | undefined) {
  if (!measure) return false;
  if (tile.file && measure(tile.file, "file") + FILE_ROOM > tile.w + 0.5)
    return true;
  return tile.title
    .split(/\s+/)
    .some((word) => measure(word, "title") + TITLE_ROOM > tile.w + 0.5);
}
/** And no taller a window than this, so the page stays short. */
const PHONE_WINDOW = 340;

/** Whether a box straddles one of a group's edges (partly in, partly out). */
function onRim(box: Rect, group: Rect) {
  const overlapsGroup =
    box.x < group.x + group.w &&
    box.x + box.w > group.x &&
    box.y < group.y + group.h &&
    box.y + box.h > group.y;
  const within =
    box.x >= group.x &&
    box.x + box.w <= group.x + group.w &&
    box.y >= group.y &&
    box.y + box.h <= group.y + group.h;
  return overlapsGroup && !within;
}

const insideX = (item: Rect, tx: number, area: FrameArea) =>
  item.x + tx >= area.left - 0.5 && item.x + item.w + tx <= area.right + 0.5;

const insideY = (item: Rect, ty: number, area: FrameArea) =>
  item.y + ty >= area.top - 0.5 && item.y + item.h + ty <= area.bottom + 0.5;

const inside = (item: Rect, offset: Frame, area: FrameArea) =>
  insideX(item, offset.tx, area) && insideY(item, offset.ty, area);

/** The box a channel's route (and its arrowhead) covers. */
function grooveBox(groove: CarvedGroove): Rect {
  const numbers = groove.d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const xs = [groove.tip.x];
  const ys = [groove.tip.y];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    xs.push(numbers[i]!);
    ys.push(numbers[i + 1]!);
  }
  const x0 = Math.min(...xs) - 2;
  const y0 = Math.min(...ys) - 2;
  return {
    x: x0,
    y: y0,
    w: Math.max(...xs) + 2 - x0,
    h: Math.max(...ys) + 2 - y0,
  };
}

const boxes = new WeakMap<CarvedGeometry, Map<string, Rect>>();
function grooveBoxes(geometry: CarvedGeometry) {
  let map = boxes.get(geometry);
  if (!map) {
    map = new Map(geometry.grooves.map((g) => [g.id, grooveBox(g)]));
    boxes.set(geometry, map);
  }
  return map;
}

/** A channel with no words on it that climbs back up against the flow
 *  (a feedback loop drawn as a long rising line), or that runs a very
 *  long way: on a crop it reads as a stray line, since no name says what
 *  it is, so the home page leaves it out. Unnamed steps down the flow stay. */
const STRAY_CLIMB = 160;
const STRAY_RUN = 600;
const strays = new WeakMap<CarvedGeometry, Set<string>>();
function strayGrooves(geometry: CarvedGeometry) {
  let set = strays.get(geometry);
  if (!set) {
    const named = new Set(geometry.labels.map((label) => label.id));
    const routes = grooveBoxes(geometry);
    const tiles = new Map(geometry.tiles.map((tile) => [tile.id, tile]));
    const middle = (id: string) => {
      const tile = tiles.get(id);
      return tile ? tile.y + tile.h / 2 : 0;
    };
    set = new Set(
      geometry.grooves
        .filter((groove) => {
          if (named.has(groove.id)) return false;
          const box = routes.get(groove.id)!;
          const run = box.w + box.h;
          const climbs = middle(groove.to) < middle(groove.from) - 20;
          return run > STRAY_RUN || (climbs && run > STRAY_CLIMB);
        })
        .map((groove) => groove.id),
    );
    strays.set(geometry, set);
  }
  return set;
}

/** Every id the renderer draws. */
function allIds(geometry: CarvedGeometry) {
  return [
    ...geometry.pockets.map((pocket) => pocket.id),
    ...geometry.tiles.map((tile) => tile.id),
    ...geometry.grooves.map((groove) => groove.id),
    ...geometry.labels.map((label) => label.id),
  ];
}

/**
 * The parts out of view at an offset. A group shows only whole, with all
 * its keys; a key only whole; a channel only when both its keys show and
 * its whole route (and its label) lies inside the strip. So nothing is cut
 * by an edge and nothing runs off into the rest of the page.
 */
export function hiddenAt(
  geometry: CarvedGeometry,
  offset: Frame,
  area: FrameArea,
): Set<string> {
  const hidden = new Set<string>();
  const goneGroups: Rect[] = [];
  for (const pocket of geometry.pockets) {
    if (inside(pocket, offset, area)) continue;
    hidden.add(pocket.id);
    for (const id of pocket.members) hidden.add(id);
    goneGroups.push(pocket);
  }
  const inGoneGroup = (item: Rect) => {
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    return goneGroups.some(
      (group) =>
        cx > group.x &&
        cx < group.x + group.w &&
        cy > group.y &&
        cy < group.y + group.h,
    );
  };
  for (const item of [...geometry.tiles, ...geometry.labels]) {
    if (!inside(item, offset, area) || inGoneGroup(item)) hidden.add(item.id);
  }
  const routes = grooveBoxes(geometry);
  const stray = strayGrooves(geometry);
  for (const groove of geometry.grooves) {
    if (
      stray.has(groove.id) ||
      hidden.has(groove.from) ||
      hidden.has(groove.to) ||
      !inside(routes.get(groove.id)!, offset, area)
    )
      hidden.add(groove.id);
  }
  return hidden;
}

/** The keys with any channel at all (one with none can't be explained). */
const connectedKeys = new WeakMap<CarvedGeometry, Set<string>>();
function connected(geometry: CarvedGeometry) {
  let set = connectedKeys.get(geometry);
  if (!set) {
    set = new Set(geometry.grooves.flatMap((g) => [g.from, g.to]));
    connectedKeys.set(geometry, set);
  }
  return set;
}

/** What a crop is worth: whole keys, the entry, the chosen group. */
function scoreOf(
  geometry: CarvedGeometry,
  offset: Frame,
  area: FrameArea,
  hidden: Set<string>,
  focusGroup: string | undefined,
  measure: Measure | undefined,
) {
  let score = 0;
  let entry = false;
  for (const tile of geometry.tiles) {
    if (hidden.has(tile.id)) {
      // A key cut by a side of the strip leaves a hole where it would be.
      const y = tile.y + offset.ty;
      const x = tile.x + offset.tx;
      const cut =
        y < area.bottom &&
        y + tile.h > area.top &&
        ((x < area.left && x + tile.w > area.left) ||
          (x < area.right && x + tile.w > area.right));
      if (cut) score -= CUT_KEY_COST;
      continue;
    }
    // A key that names its file says more; one that had to fold its name
    // reads a little worse.
    score +=
      10 +
      (tile.file ? 2 : 0) -
      (tile.wrap ? 2 : 0) -
      (cutShort(tile, measure) ? CUT_SHORT_COST : 0);
    if (tile.depth === 0) entry = true;
  }
  if (entry) score += 10;
  // Each channel on show says how two parts work together; a key with
  // none of its channels on show sits there unexplained.
  const linked = new Set<string>();
  for (const groove of geometry.grooves) {
    if (hidden.has(groove.id)) continue;
    score += CHANNEL_WORTH;
    linked.add(groove.from);
    linked.add(groove.to);
  }
  for (const tile of geometry.tiles)
    if (
      !hidden.has(tile.id) &&
      !linked.has(tile.id) &&
      connected(geometry).has(tile.id)
    )
      score -= LONE_KEY_COST;
  // A channel's name stamped across a group's rim reads as a collision.
  const shownPockets = geometry.pockets.filter((p) => !hidden.has(p.id));
  for (const label of geometry.labels) {
    if (hidden.has(label.id)) continue;
    if (shownPockets.some((pocket) => onRim(label, pocket)))
      score -= RIM_LABEL_COST;
  }
  if (focusGroup && geometry.pockets.some((p) => p.id === focusGroup))
    if (!hidden.has(focusGroup)) score += FOCUS_BONUS;
  return score;
}

const sameSet = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

/** The box of everything that shows. */
export function shownBox(
  geometry: CarvedGeometry,
  hidden: ReadonlySet<string>,
): Rect | null {
  const routes = grooveBoxes(geometry);
  const rects: Rect[] = [
    ...geometry.pockets.filter((p) => !hidden.has(p.id)),
    ...geometry.tiles.filter((t) => !hidden.has(t.id)),
    ...geometry.labels.filter((l) => !hidden.has(l.id)),
    ...geometry.grooves
      .filter((g) => !hidden.has(g.id))
      .map((g) => routes.get(g.id)!),
  ];
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * The offset that shows the most whole keys: every candidate lines some
 * key's or group's edge up with a side of the strip, and its top with the
 * strip's top, and the best wins. Showing the diagram's entry point and,
 * most of all, `focusGroup` whole count in a candidate's favour. What wins
 * is then centred in the strip, when that shows exactly the same parts.
 */
export function frameDiagram(
  geometry: CarvedGeometry,
  area: FrameArea,
  options: { focusGroup?: string; measure?: Measure } = {},
): ScoredFrame {
  const solid = [...geometry.tiles, ...geometry.pockets];
  const xs = new Set<number>();
  const ys = new Set<number>();
  for (const item of solid) {
    xs.add(Math.round(area.left - item.x));
    xs.add(Math.round(area.right - (item.x + item.w)));
    ys.add(Math.round(area.top - item.y));
  }

  let best: ScoredFrame | null = null;
  for (const tx of xs) {
    for (const ty of ys) {
      const offset = { tx, ty };
      const hidden = hiddenAt(geometry, offset, area);
      if (geometry.tiles.every((tile) => hidden.has(tile.id))) continue;
      // Starting near the top of the diagram reads best.
      const score =
        scoreOf(
          geometry,
          offset,
          area,
          hidden,
          options.focusGroup,
          options.measure,
        ) +
        ty * 0.01;
      if (!best || score > best.score) best = { tx, ty, score, hidden };
    }
  }
  if (!best) {
    const tx = Math.round(area.left - geometry.bounds.x0);
    const ty = Math.round(area.top - geometry.bounds.y0);
    return {
      tx,
      ty,
      score: -Infinity,
      hidden: hiddenAt(geometry, { tx, ty }, area),
    };
  }
  return centre(geometry, area, best);
}

/** Slide what shows to the middle of the strip, if nothing else comes in
 *  or goes out on the way. */
function centre(
  geometry: CarvedGeometry,
  area: FrameArea,
  frame: ScoredFrame,
): ScoredFrame {
  const box = shownBox(geometry, frame.hidden);
  if (!box) return frame;
  const dx = Math.round(
    (area.left + area.right) / 2 - (box.x + box.w / 2 + frame.tx),
  );
  const dy = Math.round(
    (area.top + area.bottom) / 2 - (box.y + box.h / 2 + frame.ty),
  );
  for (const share of [1, 0.66, 0.33]) {
    for (const [sx, sy] of [
      [share, share],
      [share, 0],
      [0, share],
    ] as const) {
      if (!sx && !sy) continue;
      const tx = frame.tx + Math.round(dx * sx);
      const ty = frame.ty + Math.round(dy * sy);
      const hidden = hiddenAt(geometry, { tx, ty }, area);
      if (sameSet(hidden, frame.hidden)) return { ...frame, tx, ty, hidden };
    }
  }
  return frame;
}

/**
 * A phone's crop: the best handful of connected keys that fit the screen
 * whole, with the channels between them, centred. Groups show only if they
 * fit whole too; everything else is out of view.
 */
export function frameFew(
  geometry: CarvedGeometry,
  area: FrameArea,
  options: {
    focusGroup?: string;
    /** Text widths: a key whose file line is cut short reads poorly. */
    measure?: Measure;
  } = {},
): ScoredFrame {
  const { measure } = options;
  const window: FrameArea = {
    ...area,
    bottom: Math.min(area.bottom, area.top + PHONE_WINDOW),
  };
  const routes = grooveBoxes(geometry);
  const stray = strayGrooves(geometry);
  const focus = geometry.pockets.find((p) => p.id === options.focusGroup);
  const xs = new Set<number>();
  const ys = new Set<number>();
  for (const tile of geometry.tiles) {
    xs.add(Math.round(window.left - tile.x));
    xs.add(Math.round(window.right - (tile.x + tile.w)));
    ys.add(Math.round(window.top - tile.y));
  }
  const labelOf = new Map(geometry.labels.map((label) => [label.id, label]));

  let best: { score: number; offset: Frame; keys: Set<string> } | null = null;
  for (const tx of xs) {
    for (const ty of ys) {
      const offset = { tx, ty };
      const fits = geometry.tiles.filter((tile) =>
        inside(tile, offset, window),
      );
      if (!fits.length) continue;
      const ids = new Set(fits.map((tile) => tile.id));
      // Keys joined by a channel that fits whole, label and all.
      const parent = new Map([...ids].map((id) => [id, id]));
      const root = (id: string): string => {
        const up = parent.get(id)!;
        return up === id ? id : root(up);
      };
      for (const groove of geometry.grooves) {
        if (stray.has(groove.id)) continue;
        if (!ids.has(groove.from) || !ids.has(groove.to)) continue;
        const label = labelOf.get(groove.id);
        if (!inside(routes.get(groove.id)!, offset, window)) continue;
        if (label && !inside(label, offset, window)) continue;
        parent.set(root(groove.from), root(groove.to));
      }
      const groups = new Map<string, typeof fits>();
      for (const tile of fits) {
        const key = root(tile.id);
        groups.set(key, [...(groups.get(key) ?? []), tile]);
      }
      for (const members of groups.values()) {
        // The best few: keys with a file line read best; a lone circle
        // says little.
        const worth = members
          .map(
            (tile) =>
              (tile.file ? 12 : 6) -
              (tile.wrap ? 2 : 0) -
              (cutShort(tile, measure) ? 12 : 0) -
              (tile.round ? 4 : 0) +
              (focus?.members.includes(tile.id) ? 3 : 0),
          )
          .sort((a, b) => b - a);
        const score =
          worth.slice(0, PHONE_KEYS).reduce((sum, value) => sum + value, 0) -
          Math.max(0, members.length - PHONE_KEYS) * 4 +
          (members.length > 1 ? 0 : -20) +
          ty * 0.001;
        if (!best || score > best.score)
          best = {
            score,
            offset,
            keys: new Set(members.map((tile) => tile.id)),
          };
      }
    }
  }
  if (!best) return frameDiagram(geometry, area, options);

  const { offset, keys } = best;
  const shown = new Set(keys);
  for (const groove of geometry.grooves) {
    if (stray.has(groove.id)) continue;
    if (!keys.has(groove.from) || !keys.has(groove.to)) continue;
    const label = labelOf.get(groove.id);
    if (!inside(routes.get(groove.id)!, offset, window)) continue;
    if (label && !inside(label, offset, window)) continue;
    shown.add(groove.id);
  }
  for (const pocket of geometry.pockets) {
    if (
      inside(pocket, offset, window) &&
      pocket.members.every((id) => keys.has(id))
    )
      shown.add(pocket.id);
  }
  const hidden = new Set(allIds(geometry).filter((id) => !shown.has(id)));
  // Centred across on the keys (a name beside a channel doesn't pull them
  // off centre), as long as everything that shows stays in the strip; set
  // at the top of the strip, which the page fits to it.
  const box = shownBox(geometry, hidden)!;
  const keyed = geometry.tiles.filter((tile) => keys.has(tile.id));
  const k0 = Math.min(...keyed.map((tile) => tile.x));
  const k1 = Math.max(...keyed.map((tile) => tile.x + tile.w));
  const centred = (area.left + area.right) / 2 - (k0 + k1) / 2;
  const tx =
    box.w > area.right - area.left
      ? (area.left + area.right) / 2 - (box.x + box.w / 2)
      : Math.max(
          area.left - box.x,
          Math.min(area.right - (box.x + box.w), centred),
        );
  return {
    tx: Math.round(tx),
    ty: Math.round(area.top - box.y),
    score: best.score,
    hidden,
  };
}

/**
 * The group whose header row carries the repository's caption on a wide
 * screen: the example's own group if it shows, else the widest showing,
 * with the clear run of its header row the caption takes. Null when no
 * showing group has room (the caption then sits above the strip).
 */
export function captionGroup(
  geometry: CarvedGeometry,
  hidden: ReadonlySet<string>,
  focusGroup: string | undefined,
  minWidth = 190,
) {
  const shown = geometry.pockets.filter((pocket) => !hidden.has(pocket.id));
  const order = [
    ...shown.filter((pocket) => pocket.id === focusGroup),
    ...shown
      .filter((pocket) => pocket.id !== focusGroup)
      .sort((a, b) => b.w - a.w),
  ];
  for (const pocket of order) {
    const slot = headerRowSlot(geometry, hidden, pocket, minWidth);
    if (slot) return { ...pocket, slot };
  }
  return null;
}

/**
 * The widest clear run of a group's header row, right of its name: where
 * the repository's caption can sit without a channel, key or label
 * crossing it. In the plane's pixels; null when the row has no room.
 */
export function headerRowSlot(
  geometry: CarvedGeometry,
  hidden: ReadonlySet<string>,
  pocket: CarvedGeometry["pockets"][number],
  minWidth = 120,
): { left: number; right: number } | null {
  const top = pocket.labelBox.y - 2;
  const bottom = pocket.labelBox.y + pocket.labelBox.h + 2;
  const blocked: [number, number][] = [];
  const block = (rect: Rect) => {
    if (rect.y < bottom && rect.y + rect.h > top)
      blocked.push([rect.x - 10, rect.x + rect.w + 10]);
  };
  for (const tile of geometry.tiles) if (!hidden.has(tile.id)) block(tile);
  for (const label of geometry.labels) if (!hidden.has(label.id)) block(label);
  for (const groove of geometry.grooves) {
    if (hidden.has(groove.id)) continue;
    const numbers = groove.d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    for (let i = 0; i + 3 < numbers.length; i += 2) {
      const [x0, y0, x1, y1] = numbers.slice(i, i + 4) as [
        number,
        number,
        number,
        number,
      ];
      block({
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        w: Math.abs(x1 - x0),
        h: Math.abs(y1 - y0),
      });
    }
  }
  let start = pocket.labelBox.x + pocket.labelBox.w + 16;
  const end = pocket.x + pocket.w - 16;
  let best: { left: number; right: number } | null = null;
  const consider = (left: number, right: number) => {
    if (
      right - left >= minWidth &&
      (!best || right - left > best.right - best.left)
    )
      best = { left, right };
  };
  for (const [a, b] of blocked.sort((p, q) => p[0] - q[0])) {
    if (b <= start) continue;
    if (a >= end) break;
    consider(start, Math.min(a, end));
    start = Math.max(start, b);
  }
  consider(start, end);
  return best;
}

/**
 * Keys whose file name was cut short to keep clear of a neighbour level
 * with them, widened into free room on their other side when there is
 * some (their group grows with them), so the showcase reads whole. Returns
 * a new geometry; keys with no room either side stay as they were.
 */
export function widenCutKeys(
  geometry: CarvedGeometry,
  measure: Measure,
): CarvedGeometry {
  const tiles = geometry.tiles.map((tile) => ({ ...tile }));
  const pockets = geometry.pockets.map((pocket) => ({ ...pocket }));
  let changed = false;
  for (const tile of tiles) {
    if (tile.round || !tile.file || !cutShort(tile, measure)) continue;
    const need =
      measure(tile.file, "file") + (tile.wrap ? FILE_ROOM : FILE_ROOM + 12);
    const extra = Math.ceil(need - tile.w);
    if (extra <= 0) continue;
    const level = tiles.filter(
      (other) =>
        other !== tile &&
        other.y < tile.y + tile.h + 8 &&
        tile.y < other.y + other.h + 8,
    );
    const right = Math.min(
      Infinity,
      ...level
        .filter((other) => other.x >= tile.x + tile.w)
        .map((other) => other.x - (tile.x + tile.w)),
    );
    const left = Math.min(
      Infinity,
      ...level
        .filter((other) => other.x + other.w <= tile.x)
        .map((other) => tile.x - (other.x + other.w)),
    );
    // Into the room on the right first, then on the left, keeping a gap.
    const toRight = Math.max(0, Math.min(extra, right - 16));
    const toLeft = extra - toRight;
    if (toLeft > Math.max(0, left - 16)) continue;
    tile.x -= toLeft;
    tile.w += extra;
    changed = true;
    for (const pocket of pockets) {
      if (!pocket.members.includes(tile.id)) continue;
      const x1 = Math.max(pocket.x + pocket.w, tile.x + tile.w + 14);
      const x0 = Math.min(pocket.x, tile.x - 14);
      if (x0 < pocket.x) pocket.labelBox = { ...pocket.labelBox, x: x0 + 10 };
      pocket.x = x0;
      pocket.w = x1 - x0;
    }
  }
  if (!changed) return geometry;
  const boxes: Rect[] = [...tiles, ...pockets, ...geometry.labels];
  const bounds = {
    x0: Math.min(geometry.bounds.x0, ...boxes.map((box) => box.x)),
    y0: geometry.bounds.y0,
    x1: Math.max(geometry.bounds.x1, ...boxes.map((box) => box.x + box.w)),
    y1: geometry.bounds.y1,
  };
  return { ...geometry, tiles, pockets, bounds };
}
