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
  for (const groove of geometry.grooves) {
    if (
      hidden.has(groove.from) ||
      hidden.has(groove.to) ||
      !inside(routes.get(groove.id)!, offset, area)
    )
      hidden.add(groove.id);
  }
  return hidden;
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
      (cutShort(tile, measure) ? 8 : 0);
    if (tile.depth === 0) entry = true;
  }
  if (entry) score += 10;
  if (focusGroup && geometry.pockets.some((p) => p.id === focusGroup))
    if (!hidden.has(focusGroup)) score += FOCUS_BONUS;
  return score;
}

const sameSet = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

/** The box of everything that shows. */
function shownBox(geometry: CarvedGeometry, hidden: Set<string>): Rect | null {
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
  const box = shownBox(geometry, hidden)!;
  return {
    tx: Math.round((area.left + area.right) / 2 - (box.x + box.w / 2)),
    ty: Math.round((area.top + area.bottom) / 2 - (box.y + box.h / 2)),
    score: best.score,
    hidden,
  };
}
