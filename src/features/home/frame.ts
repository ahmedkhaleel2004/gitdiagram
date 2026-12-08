import type { CarvedGeometry, Rect } from "~/components/e6/carved-geometry";

/**
 * Where to put a carved diagram inside the part of the slab it may use, so
 * the crop looks chosen: whole keys and whole groups only, never one cut by
 * the slab's edge or showing half under the words. The bottom may run on
 * (the page fades it out). Pure, so it is tested without a browser.
 */

export interface FrameArea {
  /** The usable strip, in the relief's pixels. */
  left: number;
  right: number;
  top: number;
  /** Where the bottom fade begins; content may run on past it. */
  bottom: number;
}

export interface Frame {
  tx: number;
  ty: number;
}

export interface ScoredFrame extends Frame {
  /** How good the crop is: about ten per whole key shown. */
  score: number;
}

interface Item extends Rect {
  id: string;
  kind: "tile" | "pocket" | "label";
  wrap?: boolean;
  file?: string | null;
}

function itemsOf(geometry: CarvedGeometry): Item[] {
  return [
    ...geometry.tiles.map((tile) => ({ ...tile, kind: "tile" as const })),
    ...geometry.pockets.map((pocket) => ({
      ...pocket,
      kind: "pocket" as const,
    })),
    ...geometry.labels.map((label) => ({ ...label, kind: "label" as const })),
  ];
}

/** How far past the fade's start a part can still be made out. */
const BELOW_FADE = 60;
const CUT_KEY_COST = 15;
/** What showing the chosen group is worth: more than any shrink costs. */
const FOCUS_BONUS = 150;

const inside = (item: Rect, tx: number, area: FrameArea) =>
  item.x + tx >= area.left - 0.5 && item.x + item.w + tx <= area.right + 0.5;

const crosses = (item: Rect, tx: number, line: number) =>
  item.x + tx < line - 0.5 && item.x + item.w + tx > line + 0.5;

/**
 * The parts to put out of view at an offset: anything not wholly inside
 * the strip across, or slid up under the caption. A group that goes takes
 * its keys and labels with it, so no key floats without its group, and a
 * channel that would end in nothing goes with its key. On
 * phones (`keepPockets`) groups may run off the sides, where they are wider
 * than the screen.
 */
export function hiddenAt(
  geometry: CarvedGeometry,
  offset: Frame,
  area: FrameArea,
  options: { keepPockets?: boolean } = {},
): Set<string> {
  const hidden = new Set<string>();
  const goneGroups: Rect[] = [];
  for (const pocket of geometry.pockets) {
    // Up under the caption, a group goes on phones too.
    const above = pocket.y + offset.ty < area.top - 2;
    const cut = !options.keepPockets && !inside(pocket, offset.tx, area);
    if (!above && !cut) continue;
    hidden.add(pocket.id);
    for (const id of pocket.members) hidden.add(id);
    goneGroups.push(pocket);
  }
  for (const item of [...geometry.tiles, ...geometry.labels]) {
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    if (
      !inside(item, offset.tx, area) ||
      item.y + offset.ty < area.top - 2 ||
      goneGroups.some(
        (group) =>
          cx > group.x &&
          cx < group.x + group.w &&
          cy > group.y &&
          cy < group.y + group.h,
      )
    )
      hidden.add(item.id);
  }
  // A channel whose part went out of view right where it would be seen
  // (not off the slab or under the words) would start or end in nothing:
  // it goes too, with its label.
  const tiles = new Map(geometry.tiles.map((tile) => [tile.id, tile]));
  const inPlainSight = (id: string) => {
    const tile = tiles.get(id);
    if (!tile || !hidden.has(id)) return false;
    const cx = tile.x + tile.w / 2 + offset.tx;
    const cy = tile.y + tile.h / 2 + offset.ty;
    return (
      cx > area.left - 24 &&
      cx < area.right + 40 &&
      cy > 0 &&
      cy < area.bottom + BELOW_FADE
    );
  };
  for (const groove of geometry.grooves) {
    if (inPlainSight(groove.from) || inPlainSight(groove.to))
      hidden.add(groove.id);
  }
  return hidden;
}

/**
 * The offset that shows the most whole keys, from the top of the diagram:
 * every candidate lines some key's or group's edge up with a side of the
 * strip, and the best wins. Whatever a side would cut is put out of view
 * instead (groups may run off the sides with `keepPockets`, on phones), and
 * that costs the candidate. Showing
 * the diagram's entry point, and starting high, count in a candidate's
 * favour, and most of all showing `focusGroup`, whole, near the top.
 */
export function frameDiagram(
  geometry: CarvedGeometry,
  area: FrameArea,
  options: { focusGroup?: string; keepPockets?: boolean } = {},
): ScoredFrame {
  const items = itemsOf(geometry);
  const solid = items.filter((item) => item.kind !== "label");
  const candidates = new Set<number>();
  for (const item of solid) {
    candidates.add(Math.round(area.left - item.x));
    candidates.add(Math.round(area.right - (item.x + item.w)));
  }
  const focus = geometry.pockets.find(
    (pocket) => pocket.id === options.focusGroup,
  );

  let best: ScoredFrame | null = null;
  for (const tx of candidates) {
    // A group cut by a side goes, and its keys with it.
    const voided = new Set<string>();
    if (!options.keepPockets) {
      for (const pocket of geometry.pockets) {
        if (!inside(pocket, tx, area))
          for (const id of pocket.members) voided.add(id);
      }
    }
    const across = solid.filter(
      (item) => !voided.has(item.id) && inside(item, tx, area),
    );
    if (!across.some((item) => item.kind === "tile")) continue;
    // Start at the top of what will show, group names included (a group
    // may run off the sides on phones, but its name stays clear of the
    // caption).
    const shown = new Set(across.map((item) => item.id));
    const tops = [
      ...across.map((item) => item.y),
      ...geometry.pockets
        .filter((pocket) => pocket.members.some((id) => shown.has(id)))
        .map((pocket) => pocket.y),
    ];
    const ty = Math.round(area.top - Math.min(...tops));
    let score = 0;
    for (const item of solid) {
      // Only what can be seen counts: not parts below the fade, nor parts
      // up under the caption (they go).
      if (item.y + ty > area.bottom + BELOW_FADE) continue;
      if (item.y + ty < area.top - 2) continue;
      const cut = crosses(item, tx, area.left) || crosses(item, tx, area.right);
      if (item.kind === "tile") {
        if (voided.has(item.id)) continue;
        // A key cut by a side is put out of view (never shown cut), but its
        // channels then end in nothing: worth avoiding.
        if (cut) score -= CUT_KEY_COST;
        else if (inside(item, tx, area)) {
          const bottom = item.y + item.h + ty;
          // A key that names its file says more; one that had to fold its
          // name reads a little worse.
          if (bottom <= area.bottom)
            score += 10 + (item.file ? 2 : 0) - (item.wrap ? 2 : 0);
          else if (item.y + ty < area.bottom) score += 3;
        }
      } else if (cut && !options.keepPockets) {
        score -= 40;
      }
    }
    const entry = geometry.tiles.filter((tile) => tile.depth === 0);
    if (
      entry.some(
        (tile) =>
          !voided.has(tile.id) &&
          inside(tile, tx, area) &&
          tile.y + tile.h + ty <= area.bottom,
      )
    )
      score += 10;
    // Starting near the top of the diagram reads best.
    score -= Math.min(...across.map((item) => item.y)) * 0.01;
    // The group chosen to show first, whole and near the top.
    if (
      focus &&
      inside(focus, tx, area) &&
      focus.y + ty >= area.top - 2 &&
      focus.y + ty < area.top + (area.bottom - area.top) / 2
    )
      score += FOCUS_BONUS;
    if (!best || score > best.score) best = { tx, ty, score };
  }
  return (
    best ?? {
      tx: Math.round(area.left - geometry.bounds.x0),
      ty: Math.round(area.top - geometry.bounds.y0),
      score: -Infinity,
    }
  );
}
