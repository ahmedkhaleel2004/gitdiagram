/**
 * The block mark's family, drawn from one geometry: an isometric block with
 * its near top corner cut away and lit inside. Each variant changes only the
 * treatment (proportions, cut depth, colours, rim, rounding, edges), so they
 * stay one family. Used by the logo switcher on preview hosts; the live mark
 * is still src/components/e6/brand-mark.tsx until one is picked.
 */

type Paint = string | { from: string; to: string; angle?: "down" | "diag" };

export interface MarkSpec {
  /** Share of the edge the cut removes (0.5: half). */
  cut: number;
  /** The block's top edge and its height, in a 56-unit box. */
  edge?: number;
  height?: number;
  top: Paint;
  left: Paint;
  right: Paint;
  /** Inside the cut: the wall facing left, the one facing right, the floor. */
  wallA: Paint;
  wallB: Paint;
  floor: Paint;
  /** Outer outline; light/dark page colours, `null` for none. */
  rim?: { width: number; light: string | null; dark: string | null };
  /** A white line along the top's two back edges. */
  shine?: number;
  /** A lit lip along the cut's top edges (carved, like E6's channels). */
  lip?: number;
  /** Corner rounding of the outline, in units. */
  round?: number;
  /** Lines along every edge (an engraved drawing). */
  edges?: { width: number; light: string; dark: string };
  /** The block sits on a raised purple key. */
  key?: boolean;
}

type Point = [number, number];

export interface MarkShape {
  kind: "polygon" | "path";
  /** Points for a polygon, a path for rounded outlines. */
  geometry: string;
  fill: Paint | "none";
  stroke?: Paint;
  strokeWidth?: number;
  /** "rim" and "edge" strokes follow the page theme. */
  role?: "rim" | "edge" | "shine";
  opacity?: number;
  linecap?: boolean;
}

export interface MarkDrawing {
  viewBox: string;
  /** A rounded outline the faces are clipped to. */
  clip?: string;
  /** Drawn before the clip (a key under the block). */
  under: MarkShape[];
  shapes: MarkShape[];
  /** Drawn after the clip (rim, edges). */
  over: MarkShape[];
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const pts = (list: Point[]) =>
  list.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(" ");

/** A closed outline with each corner rounded by `r`. */
function roundedPath(list: Point[], r: number) {
  const n = list.length;
  let d = "";
  for (let i = 0; i < n; i++) {
    const prev = list[(i + n - 1) % n]!;
    const at = list[i]!;
    const next = list[(i + 1) % n]!;
    const toward = (to: Point, by: number): Point => {
      const dx = to[0] - at[0];
      const dy = to[1] - at[1];
      const length = Math.hypot(dx, dy);
      const k = Math.min(by, length / 2) / length;
      return [at[0] + dx * k, at[1] + dy * k];
    };
    const a = toward(prev, r);
    const b = toward(next, r);
    d += `${i === 0 ? "M" : "L"}${fmt(a[0])} ${fmt(a[1])}Q${fmt(at[0])} ${fmt(at[1])} ${fmt(b[0])} ${fmt(b[1])}`;
  }
  return `${d}Z`;
}

export function drawMark(spec: MarkSpec): MarkDrawing {
  const keyScale = spec.key ? 0.66 : 1;
  const edge = (spec.edge ?? 28) * keyScale;
  const height = (spec.height ?? 28) * keyScale;
  const cx = 32;
  // Centre the block vertically in the 4..60 box.
  const top = 32 - (edge + height) / 2;
  const cy = top + edge;
  const iso = 0.8660254 * edge;
  // x runs back-right, y back-left, z down; each 0..1.
  const at = (x: number, y: number, z: number): Point => [
    cx + (x - y) * iso,
    cy - (x + y) * 0.5 * edge + z * height,
  ];
  const f = spec.cut;
  const seam = 1.6 * keyScale;
  const face = (list: Point[], paint: Paint): MarkShape => ({
    kind: "polygon",
    geometry: pts(list),
    fill: paint,
    stroke: paint,
    strokeWidth: seam,
  });

  const outline = [
    at(1, 1, 0),
    at(1, 0, 0),
    at(1, 0, 1),
    at(0, 0, 1),
    at(0, 1, 1),
    at(0, 1, 0),
  ];
  const shapes: MarkShape[] = [
    face([at(1, 1, 0), at(1, 0, 0), at(0, 0, 0), at(0, 1, 0)], spec.top),
    face([at(0, 1, 0), at(0, 0, 0), at(0, 0, 1), at(0, 1, 1)], spec.left),
    face([at(0, 0, 0), at(1, 0, 0), at(1, 0, 1), at(0, 0, 1)], spec.right),
    face([at(0, f, 0), at(f, f, 0), at(f, f, f), at(0, f, f)], spec.wallB),
    face([at(f, 0, 0), at(f, f, 0), at(f, f, f), at(f, 0, f)], spec.wallA),
    face([at(0, 0, f), at(0, f, f), at(f, f, f), at(f, 0, f)], spec.floor),
  ];

  const over: MarkShape[] = [];
  if (spec.shine) {
    shapes.push({
      kind: "path",
      geometry:
        `M${pts([at(0, 1, 0)])}L${pts([at(1, 1, 0)])}L${pts([at(1, 0, 0)])}`.replaceAll(
          ",",
          " ",
        ),
      fill: "none",
      stroke: "#fff",
      strokeWidth: 1.1 * keyScale,
      opacity: spec.shine,
      role: "shine",
      linecap: true,
    });
  }
  if (spec.lip) {
    shapes.push({
      kind: "path",
      geometry:
        `M${pts([at(f, 0, 0)])}L${pts([at(f, f, 0)])}L${pts([at(0, f, 0)])}`.replaceAll(
          ",",
          " ",
        ),
      fill: "none",
      stroke: "#fff",
      strokeWidth: 1.3 * keyScale,
      opacity: spec.lip,
      role: "shine",
      linecap: true,
    });
  }
  if (spec.edges) {
    const lines: Point[][] = [
      [at(f, 0, 0), at(1, 0, 0)],
      [at(0, f, 0), at(0, 1, 0)],
      [at(0, 0, f), at(0, 0, 1)],
      [at(f, 0, 0), at(f, f, 0), at(0, f, 0)],
      [at(f, 0, 0), at(f, 0, f), at(0, 0, f), at(0, f, f), at(0, f, 0)],
      [at(f, f, 0), at(f, f, f)],
      [at(f, 0, f), at(f, f, f), at(0, f, f)],
    ];
    over.push({
      kind: "path",
      geometry: lines
        .map((line) =>
          line
            .map(([x, y], i) => `${i ? "L" : "M"}${fmt(x)} ${fmt(y)}`)
            .join(""),
        )
        .join(""),
      fill: "none",
      strokeWidth: spec.edges.width * keyScale,
      role: "edge",
      linecap: true,
    });
  }
  const round = (spec.round ?? 0) * keyScale;
  const clip = round ? roundedPath(outline, round) : undefined;
  if (spec.rim) {
    over.push({
      kind: round ? "path" : "polygon",
      geometry: clip ?? pts(outline),
      fill: "none",
      strokeWidth: spec.rim.width * keyScale,
      role: "rim",
    });
  }

  const under: MarkShape[] = [];
  if (spec.key) {
    const square: Point[] = [
      [6, 6],
      [58, 6],
      [58, 58],
      [6, 58],
    ];
    under.push(
      {
        kind: "path",
        geometry: roundedPath(square, 15),
        fill: { from: "#d3a6ff", to: "#a35ef5", angle: "down" },
        stroke: "rgba(76, 29, 149, 0.55)",
        strokeWidth: 1.6,
      },
      {
        kind: "path",
        geometry: "M21 7.7H43",
        fill: "none",
        stroke: "#fff",
        strokeWidth: 1.2,
        opacity: 0.8,
        linecap: true,
      },
    );
  }

  return { viewBox: "2 2 60 60", clip, under, shapes, over };
}

const NOW_RIM = { width: 1.8, light: "rgba(76, 29, 149, 0.5)", dark: null };
const INK = "#2a0d57";

/** The family on trial. `now` is today's mark, drawn the same way. */
export const MARKS = [
  {
    id: "now",
    name: "Today's block",
    spec: {
      cut: 0.5,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.75,
      rim: NOW_RIM,
    },
  },
  {
    id: "carved",
    name: "Lit edge",
    spec: {
      cut: 0.5,
      top: "#cf9efe",
      left: "#9b58f0",
      right: "#6420c2",
      wallA: "#efe2ff",
      wallB: "#cfb0f8",
      floor: "#fff",
      shine: 0.75,
      lip: 0.95,
      rim: NOW_RIM,
    },
  },
  {
    id: "deep",
    name: "Deeper purples",
    spec: {
      cut: 0.5,
      top: "#c99bff",
      left: "#8d44ec",
      right: "#5116a8",
      wallA: "#f3e9ff",
      wallB: "#d2b4fb",
      floor: "#fff",
      shine: 0.8,
      rim: { width: 1.8, light: "rgba(59, 18, 120, 0.6)", dark: null },
    },
  },
  {
    id: "contrast",
    name: "Hard light",
    spec: {
      cut: 0.5,
      top: "#e2c4ff",
      left: "#9b55f2",
      right: "#4a1199",
      wallA: "#f6eeff",
      wallB: "#c9a6fa",
      floor: "#fff",
      shine: 0.9,
      rim: { width: 1.8, light: "rgba(59, 18, 120, 0.6)", dark: null },
    },
  },
  {
    id: "rimmed",
    name: "Ink rim",
    spec: {
      cut: 0.5,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.7,
      rim: { width: 3.4, light: INK, dark: null },
      round: 1.2,
    },
  },
  {
    id: "heavy",
    name: "Heavy",
    spec: {
      cut: 0.54,
      top: "#c590ff",
      left: "#8a3ff0",
      right: "#4c12a3",
      wallA: "#fff",
      wallB: "#dcc2ff",
      floor: "#fff",
      shine: 0.85,
      rim: { width: 3.6, light: INK, dark: "#d8b4fe" },
      round: 1.6,
    },
  },
  {
    id: "boldsoft",
    name: "Bold and soft",
    spec: {
      cut: 0.52,
      top: "#c99bff",
      left: "#8d44ec",
      right: "#5116a8",
      wallA: "#f6eeff",
      wallB: "#d9bffc",
      floor: "#fff",
      shine: 0.85,
      lip: 0.6,
      round: 3.2,
      rim: { width: 2.6, light: INK, dark: null },
    },
  },
  {
    id: "drawn",
    name: "Drawn edges",
    spec: {
      cut: 0.5,
      top: "#d9b2ff",
      left: "#a466f3",
      right: "#7330cf",
      wallA: "#f6eeff",
      wallB: "#e2cdfb",
      floor: "#fff",
      rim: { width: 2.6, light: INK, dark: INK },
      edges: { width: 1.5, light: INK, dark: INK },
      round: 0.8,
    },
  },
  {
    id: "flat",
    name: "Flat",
    spec: {
      cut: 0.5,
      top: "#c084fc",
      left: "#9333ea",
      right: "#6b21a8",
      wallA: "#faf5ff",
      wallB: "#e9d5ff",
      floor: "#fff",
    },
  },
  {
    id: "gloss",
    name: "Gloss",
    spec: {
      cut: 0.5,
      top: { from: "#e6c9ff", to: "#c48cfd", angle: "diag" },
      left: { from: "#b07af7", to: "#8944e8" },
      right: { from: "#7a2cdc", to: "#541399" },
      wallA: { from: "#ffffff", to: "#efe2ff" },
      wallB: { from: "#e6d3ff", to: "#cdaef8" },
      floor: "#fff",
      shine: 0.95,
      rim: { width: 1.6, light: "rgba(76, 29, 149, 0.55)", dark: null },
    },
  },
  {
    id: "lit",
    name: "Lit inside",
    spec: {
      cut: 0.5,
      top: "#cf9ffe",
      left: "#9550ee",
      right: "#5d1bb4",
      wallA: { from: "#e9dbff", to: "#ffffff" },
      wallB: { from: "#d1b3fa", to: "#fbf7ff" },
      floor: "#fff",
      shine: 0.6,
      rim: NOW_RIM,
    },
  },
  {
    id: "deepcut",
    name: "Deep cut",
    spec: {
      cut: 0.62,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.75,
      rim: NOW_RIM,
    },
  },
  {
    id: "notch",
    name: "Small notch",
    spec: {
      cut: 0.4,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.75,
      rim: NOW_RIM,
    },
  },
  {
    id: "soft",
    name: "Soft corners",
    spec: {
      cut: 0.5,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.7,
      round: 4.5,
      rim: { width: 1.8, light: "rgba(76, 29, 149, 0.5)", dark: null },
    },
  },
  {
    id: "tall",
    name: "Tall",
    spec: {
      cut: 0.5,
      edge: 24,
      height: 33,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.75,
      rim: NOW_RIM,
    },
  },
  {
    id: "slab",
    name: "Slab",
    spec: {
      cut: 0.5,
      edge: 31,
      height: 21,
      top: "#d2a4fe",
      left: "#a060f1",
      right: "#6e22c9",
      wallA: "#f0e4ff",
      wallB: "#d6bdf7",
      floor: "#fff",
      shine: 0.75,
      rim: NOW_RIM,
    },
  },
  {
    id: "stamp",
    name: "One colour",
    spec: {
      cut: 0.5,
      top: "#7c3aed",
      left: "#7c3aed",
      right: "#7c3aed",
      wallA: "#f3eaff",
      wallB: "#ddc8fb",
      floor: "#fff",
      edges: { width: 1.8, light: "#e3d2f8", dark: "#7c3aed" },
    },
  },
  {
    id: "key",
    name: "On a key",
    spec: {
      cut: 0.5,
      key: true,
      top: "#ffffff",
      left: "#e7d4ff",
      right: "#c7a2f7",
      wallA: "#7c3aed",
      wallB: "#5b21b6",
      floor: "#4c1d95",
      shine: 0,
    },
  },
] as const satisfies readonly { id: string; name: string; spec: MarkSpec }[];
