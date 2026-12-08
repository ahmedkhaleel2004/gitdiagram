import { describe, expect, it } from "vitest";

import type {
  CarvedGeometry,
  CarvedPocket,
  CarvedTile,
} from "~/components/e6/carved-geometry";

import { frameDiagram, hiddenAt } from "./frame";

const tile = (id: string, x: number, y: number, depth = 1): CarvedTile => ({
  id,
  title: id,
  file: null,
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

// Two groups side by side; only one fits the strip at a time.
const geometry: CarvedGeometry = {
  scale: 0.6,
  tiles: [
    tile("entry", 480, 0, 0),
    tile("a1", 20, 100),
    tile("a2", 140, 100),
    tile("b1", 420, 100),
    tile("b2", 540, 100),
    tile("b3", 420, 180),
  ],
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
    expect(hidden.has("group_b")).toBe(false);
    expect(hidden.has("b1")).toBe(false);
    expect(hidden.has("group_a")).toBe(true);
    // A group that goes takes its keys with it.
    expect(hidden.has("a1")).toBe(true);
    expect(frame.tx + 400).toBeGreaterThanOrEqual(area.left);
    expect(frame.tx + 660).toBeLessThanOrEqual(area.right);
    // The top of what shows (the entry) sits at the top of the strip.
    expect(frame.ty).toBe(area.top);
    expect(hidden.has("entry")).toBe(false);
  });

  it("lets groups run off the sides on phones, but never a key", () => {
    const narrow = { left: 16, right: 386, top: 46, bottom: 400 };
    const frame = frameDiagram(geometry, narrow, { keepPockets: true });
    const hidden = hiddenAt(geometry, frame, narrow, { keepPockets: true });
    expect([...hidden].some((id) => id.startsWith("group"))).toBe(false);
    for (const t of geometry.tiles) {
      const left = t.x + frame.tx;
      const cut = left < narrow.left && left + t.w > narrow.left;
      expect(cut).toBe(false);
    }
  });

  it("hides keys that slide up under the caption", () => {
    const hidden = hiddenAt(geometry, { tx: 300, ty: 0 }, area);
    expect(hidden.has("entry")).toBe(true);
  });

  it("drops a channel that would end in nothing, keeps one that runs off", () => {
    const groove = (id: string, from: string, to: string) => ({
      id,
      from,
      to,
      d: "",
      dashed: false,
      tip: { x: 0, y: 0, angle: 0 },
    });
    const withChannels: CarvedGeometry = {
      ...geometry,
      tiles: [...geometry.tiles, tile("edge", 680, 100)],
      grooves: [
        // "edge" straddles the strip's right side: hidden in plain sight.
        groove("L_b2_edge_0", "b2", "edge"),
        // group_a sits under the words: its channel just runs off.
        groove("L_a2_b1_0", "a2", "b1"),
      ],
    };
    const hidden = hiddenAt(withChannels, { tx: 300, ty: 0 }, area);
    expect(hidden.has("edge")).toBe(true);
    expect(hidden.has("L_b2_edge_0")).toBe(true);
    expect(hidden.has("a2")).toBe(true);
    expect(hidden.has("L_a2_b1_0")).toBe(false);
  });
});
