// @vitest-environment node
import { describe, expect, it } from "vitest";

import type {
  CarvedGeometry,
  CarvedGroove,
  CarvedPocket,
  CarvedTile,
} from "~/components/e6/carved-geometry";

import {
  frameDiagram,
  frameFew,
  hiddenAt,
  hideLoose,
  widenCutKeys,
} from "./frame";

const tile = (
  id: string,
  x: number,
  y: number,
  depth = 1,
  extra: Partial<CarvedTile> = {},
): CarvedTile => ({
  id,
  title: id,
  file: `${id}.ts`,
  href: null,
  tone: "toneBlue",
  shape: "rect",
  round: false,
  wrap: false,
  depth,
  x,
  y,
  w: 100,
  h: 40,
  ...extra,
});

const pocket = (
  id: string,
  x: number,
  y: number,
  w: number,
  members: string[],
): CarvedPocket => ({
  id,
  label: id,
  members,
  x,
  y,
  w,
  h: 200,
  labelBox: { x: x + 10, y: y + 8, w: 40, h: 20 },
});

/** A straight channel from the bottom middle of one key to the top of
 *  another. */
const groove = (from: CarvedTile, to: CarvedTile): CarvedGroove => {
  const a = [from.x + 50, from.y + from.h] as const;
  const b = [to.x + 50, to.y - 3] as const;
  return {
    id: `L_${from.id}_${to.id}_0`,
    from: from.id,
    to: to.id,
    d: `M${a[0]},${a[1]}L${a[0]},${(a[1] + b[1]) / 2}L${b[0]},${(a[1] + b[1]) / 2}L${b[0]},${b[1]}`,
    dashed: false,
    tip: { x: b[0], y: b[1], angle: 90 },
  };
};

// Two groups side by side; only one fits the strip at a time.
const tiles = {
  entry: tile("entry", 480, 0, 0),
  a1: tile("a1", 20, 100),
  a2: tile("a2", 140, 100),
  b1: tile("b1", 420, 100),
  b2: tile("b2", 540, 100),
  b3: tile("b3", 420, 180),
};
const geometry: CarvedGeometry = {
  scale: 0.6,
  tiles: Object.values(tiles),
  pockets: [
    pocket("group_a", 0, 70, 260, ["a1", "a2"]),
    pocket("group_b", 400, 70, 260, ["b1", "b2", "b3"]),
  ],
  grooves: [],
  labels: [],
  bounds: { x0: 0, y0: 0, x1: 660, y1: 270 },
};

const area = { left: 700, right: 1000, top: 60, bottom: 800 };

describe("frameDiagram", () => {
  it("shows whole groups only, from the entry, with the most keys", () => {
    const frame = frameDiagram(geometry, area);
    const hidden = hiddenAt(geometry, frame, area);
    expect(hidden).toEqual(frame.hidden);
    expect(hidden.has("group_b")).toBe(false);
    expect(hidden.has("b1")).toBe(false);
    expect(hidden.has("group_a")).toBe(true);
    // A group that goes takes its keys with it.
    expect(hidden.has("a1")).toBe(true);
    expect(frame.tx + 400).toBeGreaterThanOrEqual(area.left);
    expect(frame.tx + 660).toBeLessThanOrEqual(area.right);
    expect(hidden.has("entry")).toBe(false);
  });

  it("centres what shows in the strip", () => {
    const frame = frameDiagram(geometry, area);
    // group_b and the entry span x 400..660 and y 0..270.
    expect(frame.tx + 400 - area.left).toBe(area.right - (frame.tx + 660));
    const top = frame.ty + 0 - area.top;
    const bottom = area.bottom - (frame.ty + 270);
    expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
  });

  it("hides keys cut by the top or the bottom of the strip", () => {
    const hidden = hiddenAt(geometry, { tx: 300, ty: 0 }, area);
    expect(hidden.has("entry")).toBe(true);
    const short = { ...area, bottom: 200 };
    const low = hiddenAt(geometry, { tx: 300, ty: 60 }, short);
    // group_b would run past the bottom: it goes whole.
    expect(low.has("group_b")).toBe(true);
    expect(low.has("b3")).toBe(true);
  });

  it("drops every channel that would end in nothing or run off", () => {
    const withChannels: CarvedGeometry = {
      ...geometry,
      grooves: [
        groove(tiles.entry, tiles.b2),
        // group_a sits under the words: this channel would run off.
        groove(tiles.a2, tiles.b3),
      ],
    };
    const frame = frameDiagram(withChannels, area);
    expect(frame.hidden.has("L_entry_b2_0")).toBe(false);
    expect(frame.hidden.has("L_a2_b3_0")).toBe(true);
  });
});

describe("frameFew", () => {
  // A chain of five keys down the middle, a sixth off to the side.
  const chain = [0, 1, 2, 3, 4].map((i) => tile(`k${i}`, 200, i * 70, i));
  const wide: CarvedGeometry = {
    scale: 0.5,
    tiles: [...chain, tile("far", 900, 0, 1), tile("lone", 30, 0, 0)],
    pockets: [pocket("group_all", 0, -20, 1100, ["k0", "k1", "far"])],
    grooves: chain.slice(1).map((key, i) => groove(chain[i]!, key)),
    labels: [],
    bounds: { x0: 0, y0: -20, x1: 1100, y1: 330 },
  };
  const phone = { left: 16, right: 386, top: 50, bottom: 450 };

  it("shows a connected handful of keys, centred, and nothing cut", () => {
    const frame = frameFew(wide, phone);
    const shown = wide.tiles.filter((t) => !frame.hidden.has(t.id));
    expect(shown.map((t) => t.id)).toEqual(["k0", "k1", "k2", "k3", "k4"]);
    // The group is wider than the screen: it doesn't show.
    expect(frame.hidden.has("group_all")).toBe(true);
    for (const key of shown) {
      expect(key.x + frame.tx).toBeGreaterThanOrEqual(phone.left);
      expect(key.x + key.w + frame.tx).toBeLessThanOrEqual(phone.right);
    }
    // Centred across.
    expect(200 + frame.tx - phone.left).toBe(phone.right - (300 + frame.tx));
    for (const g of wide.grooves) expect(frame.hidden.has(g.id)).toBe(false);
  });
});

describe("stray channels", () => {
  it("leaves out an unnamed channel climbing back up the flow", () => {
    const top = tile("top", 420, 100);
    const bottom = tile("bottom", 540, 300);
    const up: CarvedGroove = {
      id: "L_bottom_top_0",
      from: "bottom",
      to: "top",
      d: "M590,300L590,250L470,250L470,143",
      dashed: false,
      tip: { x: 470, y: 143, angle: -90 },
    };
    const down = groove(top, bottom);
    const g: CarvedGeometry = {
      ...geometry,
      tiles: [top, bottom],
      pockets: [],
      grooves: [up, down],
      bounds: { x0: 400, y0: 100, x1: 660, y1: 340 },
    };
    const hidden = hiddenAt(g, { tx: 300, ty: 0 }, area);
    expect(hidden.has(up.id)).toBe(true);
    expect(hidden.has(down.id)).toBe(false);
  });
});

describe("hideLoose", () => {
  it("hides a key in no group once none of its channels show", () => {
    const a = tile("a", 0, 0);
    const b = tile("b", 0, 100);
    const c = tile("c", 200, 100);
    const d = tile("d", 400, 0);
    const g: CarvedGeometry = {
      scale: 1,
      tiles: [a, b, c, d],
      pockets: [pocket("p", 180, 80, 140, ["c"])],
      grooves: [groove(a, b), groove(a, c)],
      labels: [],
      bounds: { x0: 0, y0: 0, x1: 320, y1: 280 },
    };
    const hidden = new Set([groove(a, b).id, groove(a, c).id]);
    hideLoose(g, hidden);
    // a and b float alone; c still reads as part of its group, and a key
    // that never had a channel is left be.
    expect([...hidden].filter((id) => !id.startsWith("L_")).sort()).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("widenCutKeys", () => {
  it("widens a key cut short into free room beside it", () => {
    const measure = (text: string) => text.length * 7;
    const cut = tile("cut", 300, 100, 1, {
      file: "a-very-long-file-name.ts",
      w: 100,
    });
    const neighbour = tile("left", 180, 100);
    const g: CarvedGeometry = {
      ...geometry,
      tiles: [neighbour, cut],
      pockets: [pocket("group", 160, 70, 260, ["left", "cut"])],
    };
    const wider = widenCutKeys(g, measure);
    const after = wider.tiles.find((t) => t.id === "cut")!;
    expect(after.x).toBe(300);
    expect(after.w).toBeGreaterThanOrEqual(24 * 7 + 26);
    const group = wider.pockets[0]!;
    expect(group.x + group.w).toBeGreaterThanOrEqual(after.x + after.w + 14);
    // The original is left as it was.
    expect(g.tiles[1]!.w).toBe(100);
  });
});
