// @vitest-environment node
import { describe, expect, it } from "vitest";

import type {
  CarvedLayout,
  CarvedNode,
} from "~/features/diagram/carved-layout";

import {
  carveLayout,
  cutPathAroundBoxes,
  depthFromEntry,
  roundedPath,
} from "./carved-geometry";

// 7px per character for names, 6 for mono text: close enough to the fonts.
const measure = (text: string, kind: string) =>
  text.length * (kind === "title" ? 7 : 6);

const node = (
  id: string,
  x: number,
  y: number,
  extra: Partial<CarvedNode> = {},
): CarvedNode => ({
  id,
  title: id,
  detail: null,
  file: null,
  href: null,
  tone: "toneBlue",
  shape: "rect",
  x,
  y,
  w: 100,
  h: 60,
  ...extra,
});

const layout: CarvedLayout = {
  viewBox: { x: 0, y: 0, w: 800, h: 600 },
  groups: [{ id: "group_core", label: "Core", x: 0, y: 150, w: 600, h: 200 }],
  nodes: [
    node("node_client", 250, 0, { shape: "circle", w: 80, h: 80 }),
    node("node_app", 50, 200, {
      title: "Application",
      file: "app.py",
      href: "https://github.com/o/r/blob/main/app.py",
    }),
    node("node_store", 400, 200),
  ],
  edges: [
    {
      id: "L_node_client_node_app_0",
      from: "node_client",
      to: "node_app",
      d: "M290,80L290,140L100,140L100,200",
    },
    {
      id: "L_node_app_node_store_0",
      from: "node_app",
      to: "node_store",
      d: "M150,230L400,230",
      dashed: true,
    },
  ],
  labels: [
    // On top of node_app: dropped.
    {
      id: "L_node_client_node_app_0",
      text: "calls",
      x: 60,
      y: 210,
      w: 30,
      h: 20,
    },
    // In the clear between the two keys.
    {
      id: "L_node_app_node_store_0",
      text: "writes",
      x: 250,
      y: 300,
      w: 40,
      h: 20,
    },
  ],
};

describe("carveLayout", () => {
  const geometry = carveLayout(layout, { scale: 0.5, measure });
  const tile = (id: string) => geometry.tiles.find((t) => t.id === id)!;

  it("grows keys to hold their text, around the same centre", () => {
    const app = tile("node_app");
    // "Application" at 7px + 26px of padding beats both the 50px scaled
    // box and the file line.
    expect(app.w).toBe(11 * 7 + 26);
    expect(app.x + app.w / 2).toBeCloseTo((50 + 50) * 0.5);
    expect(app.h).toBe(52);
    expect(tile("node_store").h).toBe(40);
    expect(tile("node_client").round).toBe(true);
    expect(tile("node_client").w).toBe(76);
  });

  it("grows each group around its grown keys and names its members", () => {
    const core = geometry.pockets[0]!;
    const app = tile("node_app");
    expect(core.members).toEqual(["node_app", "node_store"]);
    expect(core.x).toBeLessThanOrEqual(app.x - 14);
    expect(core.y).toBeLessThanOrEqual(app.y - 34);
  });

  it("ends each channel just short of its target's real edge", () => {
    const into = geometry.grooves.find((g) => g.to === "node_app")!;
    expect(into.tip.y).toBeCloseTo(tile("node_app").y - 3);
    expect(into.tip.angle).toBeCloseTo(90);
    const across = geometry.grooves.find((g) => g.to === "node_store")!;
    expect(across.tip.x).toBeCloseTo(tile("node_store").x - 3);
    expect(across.dashed).toBe(true);
  });

  it("stamps only the labels that clear every key", () => {
    expect(geometry.labels.map((label) => label.text)).toEqual(["writes"]);
  });

  it("raises keys from the entry outward", () => {
    expect(depthFromEntry(layout)).toEqual(
      new Map([
        ["node_client", 0],
        ["node_app", 1],
        ["node_store", 2],
      ]),
    );
    expect(tile("node_store").depth).toBe(2);
  });

  it("folds a key's name rather than let it run into a neighbour", () => {
    const crowded: CarvedLayout = {
      ...layout,
      groups: [],
      edges: [],
      labels: [],
      nodes: [
        node("node_a", 0, 0, { title: "A very long component name here" }),
        node("node_b", 110, 0, { title: "Another long component name" }),
      ],
    };
    const [a, b] = carveLayout(crowded, { scale: 1, measure }).tiles;
    expect(a!.wrap).toBe(true);
    expect(b!.wrap).toBe(true);
    expect(a!.x + a!.w).toBeLessThanOrEqual(b!.x);
  });

  it("rounds a route's bends", () => {
    expect(
      roundedPath([
        [0, 0],
        [0, 20],
        [30, 20],
      ]),
    ).toBe("M0.0,0.0L0.0,11.0Q0.0,20.0 9.0,20.0L30.0,20.0");
  });
});

describe("a bigger text size", () => {
  it("grows every key, group head and label by its measure's size", () => {
    const big = Object.assign(
      (text: string, kind: string) => measure(text, kind) * 1.2,
      { size: 1.2 },
    );
    const standard = carveLayout(layout, { scale: 0.3, measure });
    const larger = carveLayout(layout, { scale: 0.3, measure: big });
    expect(standard.text).toBe(1);
    expect(larger.text).toBe(1.2);
    const app = (geometry: typeof standard) =>
      geometry.tiles.find((tile) => tile.id === "node_app")!;
    // At this tight spacing a key's room comes from its text alone.
    expect(app(larger).h).toBeCloseTo(app(standard).h * 1.2, 5);
    // With room beside it, a key as wide as its name: the name and the
    // key's sides both at the bigger size ("node_store", 10 × 7px).
    const store = carveLayout(layout, { scale: 1, measure: big }).tiles.find(
      (tile) => tile.id === "node_store",
    )!;
    expect(store.w).toBeCloseTo((70 + 26) * 1.2, 5);
    expect(larger.pockets[0]!.labelBox.h).toBeCloseTo(
      standard.pockets[0]!.labelBox.h * 1.2,
      5,
    );
  });
});

describe("cutPathAroundBoxes", () => {
  it("leaves paths that clear every cutout box untouched", () => {
    const d = "M0.0,0.0L0.0,100.0";
    expect(cutPathAroundBoxes(d, [{ x: 50, y: 20, w: 60, h: 20, rx: 7 }])).toBe(
      d,
    );
  });

  it("cuts a vertical channel cleanly around a label box with padding and offset", () => {
    const cut = cutPathAroundBoxes(
      "M100.0,0.0L100.0,200.0",
      [{ x: 60, y: 80, w: 80, h: 20, rx: 7 }],
      0,
      0,
      2,
    );
    expect(cut).toBe("M100.0,0.0L100.0,78.0M100.0,102.0L100.0,200.0");
  });

  it("respects rounded corners when a channel skims a box edge", () => {
    // Box [0..100] x [0..20] with rx=10: at y=0, x=2 is outside the top-left arc.
    const cut = cutPathAroundBoxes("M2.0,-10.0L2.0,30.0", [
      { x: 0, y: 0, w: 100, h: 20, rx: 10 },
    ]);
    // Circle at (10,10) r=10: at x=2, dx=-8 => dy = sqrt(100-64) = 6 => y in [4, 16].
    expect(cut).toBe("M2.0,-10.0L2.0,4.0M2.0,16.0L2.0,30.0");
  });
});
