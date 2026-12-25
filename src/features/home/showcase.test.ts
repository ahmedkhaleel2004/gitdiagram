// @vitest-environment node
import { describe, expect, it } from "vitest";

import type {
  CarvedGeometry,
  CarvedGroove,
  CarvedTile,
} from "~/components/e6/carved-geometry";
import { pathCorners } from "~/features/diagram/carved-layout";

import { HOME_LAYOUTS } from "./layouts";
import {
  alignFans,
  carveShowcase,
  clearShownGroupNames,
  levelKeys,
  treeFans,
  untangle,
} from "./showcase";

const measure = (text: string, kind: string) =>
  text.length * (kind === "title" ? 6.9 : kind === "group" ? 6.6 : 5.75);

const tile = (id: string, x: number, y: number): CarvedTile => ({
  id,
  title: id,
  file: `${id}.ts`,
  href: null,
  tone: "toneBlue",
  shape: "rect",
  round: false,
  wrap: false,
  depth: 1,
  x,
  y,
  w: 100,
  h: 40,
});

const groove = (id: string, from: string, to: string, d: string) =>
  ({
    id,
    from,
    to,
    d,
    dashed: false,
    tip: { x: 0, y: 0, angle: 90 },
  }) satisfies CarvedGroove;

const base: CarvedGeometry = {
  scale: 1,
  tiles: [],
  pockets: [],
  grooves: [],
  labels: [],
  bounds: { x0: 0, y0: 0, x1: 600, y1: 400 },
};

const label = (id: string) => ({ id, text: id, x: 0, y: 0, w: 10, h: 17 });

describe("untangle", () => {
  it("keeps only named channels and drops the one crossing most", () => {
    const geometry: CarvedGeometry = {
      ...base,
      grooves: [
        // Two channels across the long one, which goes.
        groove("long", "a", "b", "M0,100L400,100"),
        groove("x1", "c", "d", "M100,0L100,200"),
        groove("x2", "e", "f", "M300,0L300,200"),
        groove("unnamed", "g", "h", "M500,0L500,200"),
      ],
      labels: [label("long"), label("x1"), label("x2")],
    };
    const kept = untangle(geometry).grooves.map((g) => g.id);
    expect(kept).toEqual(["x1", "x2"]);
  });

  it("treats lines running side by side as a tangle, a shared trunk not", () => {
    const geometry: CarvedGeometry = {
      ...base,
      grooves: [
        groove("a", "s", "t", "M0,100L300,100"),
        groove("b", "s", "u", "M0,100L200,100"),
        groove("c", "v", "w", "M50,106L250,106"),
      ],
      labels: [label("a"), label("b"), label("c")],
    };
    const kept = untangle(geometry).grooves.map((g) => g.id);
    expect(kept).toContain("a");
    expect(kept).toContain("b");
    expect(kept).not.toContain("c");
  });
});

describe("treeFans", () => {
  it("routes a part's channels down as a tree, one drop per part", () => {
    const geometry: CarvedGeometry = {
      ...base,
      tiles: [
        tile("top", 200, 0),
        tile("left", 0, 200),
        tile("right", 400, 200),
      ],
      grooves: [
        groove("L", "top", "left", "M250,40L250,120L50,120L50,197"),
        groove("R", "top", "right", "M240,40L240,130L450,130L450,197"),
      ],
    };
    const [left, right] = treeFans(geometry).grooves.map((g) =>
      pathCorners(g.d),
    );
    // Both leave the middle of the top key and split on one line.
    expect(left![0]).toEqual([250, 40]);
    expect(right![0]).toEqual([250, 40]);
    expect(left![1]![1]).toBe(right![1]![1]);
    // Each ends straight down into its own key.
    expect(left!.at(-1)).toEqual([50, 197]);
    expect(right!.at(-1)).toEqual([450, 197]);
  });
});

describe("levelKeys", () => {
  it("sets a row's odd key on the row's top edge, its channels following", () => {
    const geometry: CarvedGeometry = {
      ...base,
      tiles: [
        tile("top", 200, 0),
        tile("a", 0, 200),
        tile("b", 200, 200),
        { ...tile("odd", 400, 195) },
      ],
      grooves: [
        groove("in", "top", "odd", "M250,40L250,120L450,120L450,192"),
        groove("out", "odd", "a", "M440,235L440,300"),
      ],
    };
    const level = levelKeys(geometry);
    expect(level.tiles.map((t) => t.y)).toEqual([0, 200, 200, 200]);
    expect(pathCorners(level.grooves[0]!.d).at(-1)).toEqual([450, 197]);
    expect(level.grooves[0]!.tip.y).toBe(197);
    expect(pathCorners(level.grooves[1]!.d)[0]).toEqual([440, 240]);
  });

  it("leaves a key where a name would be in its way", () => {
    const geometry: CarvedGeometry = {
      ...base,
      tiles: [tile("a", 0, 200), tile("b", 200, 200), tile("odd", 400, 190)],
      labels: [{ id: "n", text: "n", x: 400, y: 232, w: 60, h: 17 }],
    };
    expect(levelKeys(geometry).tiles.map((t) => t.y)).toEqual([200, 200, 190]);
  });
});

describe("carveShowcase", () => {
  it("leaves out a loose part whose channels were all left out", () => {
    // The home page's scales and row spacings.
    for (const layout of Object.values(HOME_LAYOUTS))
      for (const scale of [0.6, 0.55, 0.5, 0.45])
        for (const stretch of [1, 1.2]) {
          const geometry = carveShowcase(layout, { scale, stretch, measure });
          const joined = new Set(
            geometry.grooves.flatMap((g) => [g.from, g.to]),
          );
          const grouped = new Set(geometry.pockets.flatMap((p) => p.members));
          for (const key of geometry.tiles)
            expect(joined.has(key.id) || grouped.has(key.id)).toBe(true);
        }
  });

  it("names every channel it keeps, and none of them cross", () => {
    for (const layout of Object.values(HOME_LAYOUTS)) {
      const geometry = carveShowcase(layout, {
        scale: 0.6,
        stretch: 1.2,
        measure,
      });
      const named = new Set(geometry.labels.map((l) => l.id));
      expect(geometry.grooves.length).toBeGreaterThan(5);
      for (const g of geometry.grooves) expect(named.has(g.id)).toBe(true);
      // No name sits on a key.
      for (const name of geometry.labels)
        for (const key of geometry.tiles)
          expect(
            name.x + name.w <= key.x ||
              key.x + key.w <= name.x ||
              name.y + name.h <= key.y ||
              key.y + key.h <= name.y,
          ).toBe(true);
    }
  });

  it("never leaves a name hanging over a group's edge", () => {
    for (const layout of Object.values(HOME_LAYOUTS))
      for (const scale of [0.6, 0.45])
        for (const dropsFirst of [true, false]) {
          const geometry = carveShowcase(layout, {
            scale,
            stretch: 1,
            measure,
            dropsFirst,
          });
          for (const name of geometry.labels)
            for (const pocket of geometry.pockets) {
              const overlaps =
                name.x < pocket.x + pocket.w &&
                pocket.x < name.x + name.w &&
                name.y < pocket.y + pocket.h &&
                pocket.y < name.y + name.h;
              const within =
                name.x >= pocket.x &&
                name.x + name.w <= pocket.x + pocket.w &&
                name.y >= pocket.y &&
                name.y + name.h <= pocket.y + pocket.h;
              expect(!overlaps || within).toBe(true);
            }
        }
  });

  it("puts a fan's names on the drops into their parts first", () => {
    const geometry = carveShowcase(HOME_LAYOUTS["/fastapi/fastapi"], {
      scale: 0.6,
      stretch: 1,
      measure,
      dropsFirst: true,
    });
    const fan = geometry.grooves.filter(
      (g) =>
        g.from === "node_router" &&
        [
          "node_encoding",
          "node_errors",
          "node_responses",
          "node_deps",
        ].includes(g.to),
    );
    expect(fan).toHaveLength(4);
    for (const groove of fan) {
      const name = geometry.labels.find((l) => l.id === groove.id)!;
      const [x] = pathCorners(groove.d).at(-1)!;
      expect(Math.abs(name.x + name.w / 2 - x)).toBeLessThan(1);
    }
  });
});

describe("clearShownGroupNames", () => {
  const pocket = {
    id: "g",
    label: "Group",
    members: [],
    x: 0,
    y: 100,
    w: 400,
    h: 200,
    labelBox: { x: 10, y: 108, w: 60, h: 14 },
  };
  const through = groove("in", "a", "b", "M40,0L40,180");

  it("moves a group's name off a channel on show", () => {
    const geometry = { ...base, pockets: [pocket], grooves: [through] };
    const moved = clearShownGroupNames(geometry, new Set());
    expect(moved.pockets[0]!.labelBox.x).toBeGreaterThan(40);
  });

  it("leaves it in its corner for a channel out of view", () => {
    const geometry = { ...base, pockets: [pocket], grooves: [through] };
    expect(clearShownGroupNames(geometry, new Set(["in"]))).toBe(geometry);
  });
});

describe("alignFans", () => {
  it("lines a straight drop's name up with the rest of its fan", () => {
    const name = (id: string, cx: number, cy: number) => ({
      id,
      text: id,
      x: cx - 30,
      y: cy - 8.5,
      w: 60,
      h: 17,
    });
    const geometry: CarvedGeometry = {
      ...base,
      tiles: [
        tile("top", 200, 0),
        tile("a", 0, 200),
        tile("b", 200, 200),
        tile("c", 400, 200),
      ],
      grooves: [
        groove("A", "top", "a", "M250,40L250,60L50,60L50,197"),
        groove("B", "top", "b", "M250,40L250,197"),
        groove("C", "top", "c", "M250,40L250,60L450,60L450,197"),
      ],
      labels: [name("A", 50, 150), name("B", 250, 120), name("C", 450, 150)],
    };
    const ys = alignFans(geometry).labels.map((l) => l.y + l.h / 2);
    expect(ys).toEqual([150, 150, 150]);
  });
});
