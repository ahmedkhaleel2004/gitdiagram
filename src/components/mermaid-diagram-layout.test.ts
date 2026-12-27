// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  carveLayout,
  type CarvedGeometry,
} from "~/components/e6/carved-geometry";
import { pickCarveScale } from "~/components/mermaid-diagram-carving";
import type {
  CarvedLayout,
  CarvedNode,
} from "~/features/diagram/carved-layout";
import { bundledLength } from "~/features/diagram/carved-layout";

import {
  alignRows,
  carveForViewer,
  carvingFlaws,
  liftStrayLabels,
  openingWindow,
  restoreLabels,
  fileLines,
  wrapFiles,
} from "./mermaid-diagram-layout";
import { clearGroupNames } from "./e6/group-names";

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
    const file = "store-shim-client/index.js";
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

  it("breaks a file name only after / _ . or -, and leaves one it cannot", () => {
    expect(fileLines("artifact-store.ts", 60, measure)).toEqual([
      "artifact-",
      "store.ts",
    ]);
    // Each line must fit: no break holds "useSyncExternal" in 60px.
    expect(fileLines("useSyncExternalStore.js", 60, measure)).toBeNull();
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 400, h: 600 },
      groups: [],
      nodes: [
        node("a", 0, 0, {
          title: "Hook",
          file: "useSyncExternalStoreShim.js",
          w: 160,
        }),
        node("c", 170, 0),
        node("b", 0, 300),
      ],
      edges: [edge("b", "a", "M50,300L50,60")],
      labels: [],
    };
    const carved = carveLayout(layout, { scale: 1, measure });
    const kept = wrapFiles(carved, measure).tiles[0]!;
    expect(kept.fileWrap).toBeFalsy();
    expect(kept.w).toBe(carved.tiles[0]!.w);
  });

  it("widens a key to hold its file name where the room beside it is free", () => {
    const file = "use-sync-external-store-shim-client-x.js";
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 800, h: 600 },
      groups: [],
      nodes: [
        node("a", 300, 0, { title: "Hook", file, w: 120 }),
        node("b", 300, 300),
      ],
      edges: [edge("b", "a", "M360,300L360,60")],
      labels: [],
    };
    const carved = carveLayout(layout, { scale: 1, measure });
    const before = carved.tiles[0]!;
    const after = wrapFiles(carved, measure).tiles[0]!;
    expect(after.fileWrap).toBeFalsy();
    expect(after.w).toBeGreaterThan(before.w);
    // Still centred on its channel.
    expect(after.x + after.w / 2).toBeCloseTo(before.x + before.w / 2);
  });
});

describe("alignRows", () => {
  const tile = (id: string, x: number, y: number, h = 52) => ({
    id,
    title: id,
    file: null,
    href: null,
    tone: "toneBlue" as const,
    shape: "rect" as const,
    round: false,
    wrap: false,
    depth: 1,
    x,
    y,
    w: 120,
    h,
  });
  const geometry = {
    scale: 1,
    tiles: [
      tile("top", 160, 0),
      tile("a", 0, 200),
      tile("b", 160, 194),
      tile("c", 320, 200),
    ],
    pockets: [],
    grooves: [
      {
        id: "L_top_b_0",
        from: "top",
        to: "b",
        d: "M220.0,52.0L220.0,191.0",
        dashed: false,
        tip: { x: 220, y: 191, angle: 90 },
      },
    ],
    labels: [],
    bounds: { x0: 0, y0: 0, x1: 440, y1: 252 },
  } as unknown as CarvedGeometry;

  it("puts a key a few pixels off its row on the row's top edge", () => {
    const aligned = alignRows(geometry);
    expect(aligned.tiles.map((each) => each.y)).toEqual([0, 200, 200, 200]);
  });

  it("brings the channel into a moved key along with it", () => {
    const aligned = alignRows(geometry);
    expect(aligned.grooves[0]!.tip.y).toBeCloseTo(197);
    expect(aligned.grooves[0]!.d).toContain("220.0,197.0");
  });

  it("leaves rows that already share an edge alone", () => {
    const level = {
      ...geometry,
      tiles: geometry.tiles.map((each) => ({ ...each, y: each.y && 200 })),
    };
    expect(alignRows(level)).toBe(level);
  });
});

describe("liftStrayLabels", () => {
  const groove = (id: string, d: string) => ({
    id,
    from: "x",
    to: "y",
    d,
    dashed: false,
    tip: { x: 0, y: 0, angle: 90 },
  });
  const geometry = {
    scale: 1,
    tiles: [],
    pockets: [],
    grooves: [
      groove("mine", "M100.0,0.0L100.0,200.0"),
      groove("other", "M130.0,0.0L130.0,200.0"),
    ],
    labels: [],
    bounds: { x0: 0, y0: 0, x1: 200, y1: 200 },
  } as unknown as CarvedGeometry;
  const label = (x: number, w: number) => ({
    id: "mine",
    text: "calls",
    x,
    y: 92,
    w,
    h: 17,
  });

  it("keeps a label stamped on its own channel", () => {
    const kept = { ...geometry, labels: [label(80, 40)] };
    expect(liftStrayLabels(kept).lifted).toEqual([]);
  });

  it("lifts a label another channel runs through", () => {
    const crossed = { ...geometry, labels: [label(70, 80)] };
    expect(liftStrayLabels(crossed).lifted).toHaveLength(1);
  });

  it("lifts a label that sits off its own channel", () => {
    const stray = { ...geometry, labels: [{ ...label(150, 40) }] };
    expect(liftStrayLabels(stray).geometry.labels).toEqual([]);
  });
});

describe("groups never run into each other", () => {
  it("opens room between groups that a tight carving would overlap", () => {
    const layout: CarvedLayout = {
      viewBox: { x: 0, y: 0, w: 420, h: 200 },
      groups: [
        { id: "g1", label: "Sponsorship", x: 0, y: 0, w: 200, h: 120 },
        {
          id: "g2",
          label: "Repository browsing",
          x: 205,
          y: 0,
          w: 200,
          h: 120,
        },
      ],
      nodes: [
        node("a", 40, 40, { title: "Sponsor click tracking" }),
        node("b", 245, 40, { title: "Browse index API route" }),
      ],
      edges: [],
      labels: [],
    };
    // Carved tight, the keys keep their size and the groups collide.
    expect(
      carvingFlaws(carveLayout(layout, { scale: 0.5, measure })),
    ).toBeGreaterThan(0);
    const spread = carveForViewer(layout, 0.5, measure);
    expect(carvingFlaws(spread)).toBe(0);
    const [left, right] = spread.pockets;
    expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.w + 6);
  });
});
