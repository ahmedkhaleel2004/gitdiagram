import { describe, expect, it } from "vitest";

import {
  carveLayout,
  type CarvedGeometry,
} from "~/components/e6/carved-geometry";
import { pickCarveScale } from "~/components/mermaid-diagram-carved";
import type {
  CarvedLayout,
  CarvedNode,
} from "~/features/diagram/carved-layout";

import {
  bundledLength,
  clearGroupNames,
  frameCut,
  openingWindow,
  restoreLabels,
  wrapFiles,
} from "./mermaid-diagram-layout";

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

const edge = (from: string, to: string, d: string) => ({
  id: `L_${from}_${to}_0`,
  from,
  to,
  d,
});

describe("the viewer's layout corrections", () => {
  it("measures connections that run side by side as bundles", () => {
    const base: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 600, h: 600 },
      groups: [],
      nodes: [node("a", 0, 0), node("b", 0, 500), node("c", 200, 500)],
      edges: [],
      labels: [],
    };
    // Two long runs 8 apart: 400 units of bundle.
    const bundled = {
      ...base,
      edges: [
        edge("a", "b", "M50,60L50,500"),
        edge("a", "c", "M58,60L58,460L250,460L250,500"),
      ],
    };
    expect(bundledLength(bundled)).toBeCloseTo(400, 0);
    // Far apart, or sharing a trunk exactly: no bundle.
    const apart = {
      ...base,
      edges: [edge("a", "b", "M50,60L50,500"), edge("a", "c", "M90,60L90,500")],
    };
    expect(bundledLength(apart)).toBe(0);
  });

  it("moves a group's name off a channel running through it", () => {
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 800, h: 600 },
      groups: [
        { id: "group_core", label: "Core", x: 0, y: 150, w: 600, h: 200 },
      ],
      nodes: [node("a", 0, 0), node("b", 0, 220), node("c", 400, 220)],
      // Straight down into the group's top-left corner, through its name.
      edges: [edge("a", "b", "M30,60L30,220")],
      labels: [],
    };
    const geometry = carveLayout(layout, { scale: 1, measure });
    const pocket = geometry.pockets[0]!;
    const groove = geometry.grooves[0]!;
    const grooveX = Number(/M([\d.]+)/.exec(groove.d)![1]);
    const before = pocket.labelBox;
    expect(before.x).toBeLessThan(grooveX);
    expect(before.x + before.w).toBeGreaterThan(grooveX);

    const moved = clearGroupNames(geometry).pockets[0]!.labelBox;
    expect(moved.y).toBe(before.y);
    expect(moved.x).toBeGreaterThan(grooveX);
    // Nothing to move: the same geometry comes back.
    const clear = carveLayout(
      { ...layout, edges: [edge("a", "c", "M450,60L450,220")] },
      { scale: 1, measure },
    );
    expect(clearGroupNames(clear)).toBe(clear);
  });

  it("slides a crowded label along its own channel instead of dropping it", () => {
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 400, h: 600 },
      groups: [],
      nodes: [node("a", 0, 0), node("b", 0, 400), node("c", 120, 60)],
      edges: [edge("a", "b", "M50,60L50,400")],
      // Mermaid's spot overlaps key c (x 120..220 at y 60..120).
      labels: [
        {
          id: "L_a_b_0",
          text: "calls the very long thing",
          x: 0,
          y: 80,
          w: 100,
          h: 16,
        },
      ],
    };
    const carved = carveLayout(layout, { scale: 1, measure });
    expect(carved.labels).toHaveLength(0);
    const restored = restoreLabels(carved, layout, measure);
    expect(restored.labels).toHaveLength(1);
    const label = restored.labels[0]!;
    // On its channel (x 50), clear of key c.
    expect(label.x + label.w / 2).toBeCloseTo(50, 0);
    expect(label.y).toBeGreaterThan(120);
  });

  it("carves at the tightest spacing that keeps every label", () => {
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 1000, h: 400 },
      groups: [],
      nodes: [node("a", 0, 0), node("b", 400, 0), node("c", 800, 0)],
      edges: [],
      labels: [],
    };
    // Fits whole at its widest spacing: that one.
    expect(pickCarveScale(layout, measure, 2000, 1000)).toBe(0.9);
    // Fits nowhere: the most compact, as nothing is lost.
    expect(pickCarveScale(layout, measure, 300)).toBe(0.6);
  });

  it("opens on the entry, framing as many keys as it can", () => {
    const tile = (id: string, x: number, y: number, depth: number) => ({
      id,
      title: id,
      file: null,
      href: null,
      tone: "toneBlue" as const,
      shape: "rect" as const,
      round: false,
      wrap: false,
      depth,
      x,
      y,
      w: 100,
      h: 40,
    });
    const geometry: Pick<CarvedGeometry, "tiles" | "bounds"> = {
      // The entry at x 1000; three of its parts to the right, one far left.
      tiles: [
        tile("entry", 1000, 0, 0),
        tile("one", 1150, 100, 1),
        tile("two", 1300, 100, 1),
        tile("three", 1450, 100, 1),
        tile("left", 0, 100, 1),
      ],
      bounds: { x0: 0, y0: 0, x1: 2000, y1: 2000 },
    };
    const { x, y } = openingWindow(geometry, 0, 700, 500);
    expect(y).toBe(0);
    // Holds the entry and the three beside it, centred on them.
    expect(x).toBeLessThanOrEqual(1000);
    expect(x + 700).toBeGreaterThanOrEqual(1550);
    expect(x).toBeCloseTo(1000 - (700 - 550) / 2, 0);
  });

  it("runs a long file name onto a second line where the key can grow", () => {
    const file = "useSyncExternalStoreShimClient.js";
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 400, h: 600 },
      groups: [],
      nodes: [
        node("a", 0, 0, { title: "Hook", file, w: 160 }),
        // A neighbour level with it leaves it no wider.
        node("c", 170, 0),
        node("b", 0, 300),
      ],
      edges: [edge("b", "a", "M50,300L50,60")],
      labels: [],
    };
    // Cut short: the key is narrower than its file name.
    const carved = carveLayout(layout, { scale: 1, measure });
    const before = carved.tiles[0]!;
    expect(before.w).toBeLessThan(measure(file, "file") + 24);
    const wrapped = wrapFiles(carved, measure);
    const after = wrapped.tiles[0]!;
    expect(after.fileWrap).toBe(true);
    expect(after.y).toBe(before.y);
    expect(after.h).toBe(before.h + 13);
    // The channel from below now meets the key's new bottom edge.
    expect(wrapped.grooves[0]!.tip.y).toBeCloseTo(
      carved.grooves[0]!.tip.y + 13,
    );
  });
});

describe("frameCut", () => {
  const box = (y: number, h: number) => ({ x: 0, y, w: 100, h });
  const geometry = {
    bounds: { x0: 0, y0: 0, x1: 400, y1: 1000 },
    tiles: [
      { ...box(0, 60), id: "a" },
      { ...box(300, 60), id: "b" },
      { ...box(700, 60), id: "c" },
    ],
    pockets: [{ ...box(260, 140), id: "g" }],
    labels: [],
  } as unknown as Pick<
    CarvedGeometry,
    "tiles" | "pockets" | "labels" | "bounds"
  >;

  it("ends a frame in a gap above the next row, not across a group", () => {
    // The room ends inside the group (260–400): the frame ends above it.
    const cut = frameCut(geometry, 0, 200, 330);
    expect(cut).toBeLessThanOrEqual(260 - 14);
    expect(cut).toBeGreaterThan(60);
  });

  it("keeps the whole room when its foot is already clear", () => {
    expect(frameCut(geometry, 0, 300, 600)).toBe(600);
  });

  it("would rather cut a label than end far short", () => {
    const labelled = {
      ...geometry,
      pockets: [],
      tiles: [],
      labels: [{ ...box(590, 17), id: "l", text: "calls" }],
    } as unknown as typeof geometry;
    expect(frameCut(labelled, 0, 200, 600)).toBeGreaterThan(560);
  });
});
