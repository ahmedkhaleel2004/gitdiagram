import { writeFile } from "node:fs/promises";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it } from "vitest";

import type { CarvedGeometry } from "~/components/e6/carved-geometry";
import {
  chart,
  layout,
  widthsFor,
} from "~/features/diagram/first-drawing.fixture";
import { cardWindow, prepareCardDiagram } from "./card-diagram";
import {
  CARD_DIAGRAM_ROOM,
  createRepoSocialImage,
  repoCardElement,
} from "./cards";
import { fitName, nameChunks, textEms } from "./name-fit";

const stored = { layout, text: widthsFor(layout) };

/** Every element's tag and style, function components drawn out. */
function walk(node: ReactNode, visit: (type: string, style: object) => void) {
  if (Array.isArray(node)) return node.forEach((each) => walk(each, visit));
  if (!node || typeof node !== "object" || !("type" in node)) return;
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === "function") {
    walk((element.type as (props: unknown) => ReactNode)(element.props), visit);
    return;
  }
  visit(String(element.type), (element.props.style ?? {}) as object);
  walk(element.props.children as ReactNode, visit);
}

/** A carving of `rows` rows of `columns` keys, the first one the entry. */
function grid(columns: number, rows: number): CarvedGeometry {
  const tiles = [];
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < columns; column += 1)
      tiles.push({
        id: `k${row}_${column}`,
        title: "Part",
        file: null,
        href: null,
        tone: "toneNeutral" as const,
        shape: "rect" as const,
        round: false,
        wrap: false,
        depth: row,
        x: column * 220,
        y: row * 120,
        w: 160,
        h: 48,
      });
  return {
    scale: 0.8,
    tiles,
    pockets: [],
    grooves: [],
    labels: [],
    bounds: {
      x0: 0,
      y0: 0,
      x1: (columns - 1) * 220 + 160,
      y1: (rows - 1) * 120 + 48,
    },
  };
}

describe("repository share card", () => {
  it("measures names in the card's own fonts", () => {
    expect(textEms("ab", "display")).toBeCloseTo(0.623 + 0.642);
    expect(textEms("ab", "display", -0.035)).toBeCloseTo(0.623 + 0.642 - 0.07);
  });

  it("breaks a long name between its pieces", () => {
    expect(nameChunks("accelerated-document_processing.on-aws")).toEqual([
      "accelerated-",
      "document_",
      "processing.",
      "on-",
      "aws",
    ]);
    expect(nameChunks("MyGreatRepo")).toEqual(["My", "Great", "Repo"]);
  });

  it("fits a short name on one line at the largest size", () => {
    const fitted = fitName("fastapi", {
      width: 500,
      max: 112,
      min: 40,
      maxLines: 3,
      face: "display",
    });
    expect(fitted).toEqual({ lines: ["fastapi"], size: 112 });
  });

  it("puts a long name on a few lines, each within the width", () => {
    const options = {
      width: 500,
      max: 112,
      min: 40,
      oneLineMin: 70,
      maxLines: 3,
      face: "display" as const,
      tracking: -0.035,
    };
    const fitted = fitName(
      "accelerated-intelligent-document-processing-on-aws",
      options,
    );
    expect(fitted.lines.join("")).toBe(
      "accelerated-intelligent-document-processing-on-aws",
    );
    expect(fitted.lines.length).toBeLessThanOrEqual(3);
    for (const line of fitted.lines)
      expect(
        textEms(line, "display", -0.035) * fitted.size,
      ).toBeLessThanOrEqual(500);
    // A name too long for every line is cut short, never overflowing.
    const cut = fitName("x".repeat(100), options);
    expect(cut.lines).toHaveLength(3);
    expect(cut.lines[2]!.endsWith("…")).toBe(true);
  });

  it("draws the stored layout of this diagram and no other", () => {
    const drawn = prepareCardDiagram(stored, chart, CARD_DIAGRAM_ROOM);
    expect(drawn.diagram?.geometry.tiles).toHaveLength(3);
    expect(
      prepareCardDiagram(
        stored,
        'flowchart TD\n  other["Another diagram"]',
        CARD_DIAGRAM_ROOM,
      ).problem,
    ).toMatch(/^layout:/u);
    expect(
      prepareCardDiagram({ layout }, chart, CARD_DIAGRAM_ROOM).problem,
    ).toBe("no text widths");
  });

  it("leaves out a diagram with names Satori can't draw", () => {
    // Drawn, one Arabic word fails the whole card: a 500 instead of a preview.
    const arabic = {
      ...layout,
      nodes: layout.nodes.map((node) =>
        node.id === "db" ? { ...node, title: "قاعدة البيانات" } : node,
      ),
    };
    expect(
      prepareCardDiagram(
        { layout: arabic, text: widthsFor(arabic) },
        chart.replace("Database", "قاعدة البيانات"),
        CARD_DIAGRAM_ROOM,
      ),
    ).toEqual({ problem: "names in a script pictures can't draw" });
  });

  it("shows a small diagram whole, centred, never past the largest zoom", () => {
    const drawn = prepareCardDiagram(stored, chart, CARD_DIAGRAM_ROOM).diagram!;
    const { x0, y0, x1, y1 } = drawn.geometry.bounds;
    const { window, zoom } = drawn;
    expect(zoom).toBeGreaterThanOrEqual(1);
    expect(zoom).toBeLessThanOrEqual(1.7);
    expect(window.x).toBeLessThanOrEqual(x0);
    expect(window.y).toBeLessThanOrEqual(y0);
    expect(window.x + window.w).toBeGreaterThanOrEqual(x1);
    expect(window.y + window.h).toBeGreaterThanOrEqual(y1);
  });

  it("reads a big diagram from its top, around its entry", () => {
    const { window, zoom } = cardWindow(grid(12, 12), CARD_DIAGRAM_ROOM);
    expect(zoom).toBeGreaterThanOrEqual(1);
    expect(window.w).toBeCloseTo(CARD_DIAGRAM_ROOM.width / zoom);
    // The top row, from the left edge (where the entry is).
    expect(window.y).toBeLessThan(0);
    expect(window.x).toBeLessThan(0);
  });

  it("draws with plain fills only: no shadows or filters", () => {
    const diagram = prepareCardDiagram(
      stored,
      chart,
      CARD_DIAGRAM_ROOM,
    ).diagram!;
    const costly: string[] = [];
    for (const card of [
      repoCardElement({ username: "a", repo: "b", stargazerCount: 3, diagram }),
      repoCardElement({ username: "a", repo: "b", stargazerCount: null }),
    ])
      walk(card, (type, style) => {
        for (const property of ["boxShadow", "textShadow", "filter"])
          if ((style as Record<string, unknown>)[property])
            costly.push(`${type} ${property}`);
        if (type === "filter" || type === "mask") costly.push(`svg ${type}`);
      });
    expect(costly).toEqual([]);
  });

  it("leaves the stars out when the stored diagram has none", () => {
    const texts: string[] = [];
    const collect = (node: ReactNode): void => {
      if (typeof node === "string") texts.push(node);
      if (Array.isArray(node)) return node.forEach(collect);
      if (!node || typeof node !== "object" || !("type" in node)) return;
      const element = node as ReactElement<Record<string, unknown>>;
      if (typeof element.type === "function")
        return collect(
          (element.type as (props: unknown) => ReactNode)(element.props),
        );
      collect(element.props.children as ReactNode);
    };
    collect(
      repoCardElement({
        username: "a",
        repo: "b",
        // Diagrams stored before stars were recorded.
        stargazerCount: undefined as unknown as null,
      }),
    );
    expect(texts.some((text) => text.includes("stars"))).toBe(false);
  });

  it("draws a PNG with the diagram and one with words only", async () => {
    const diagram = prepareCardDiagram(
      stored,
      chart,
      CARD_DIAGRAM_ROOM,
    ).diagram!;
    for (const [name, data] of [
      [
        "diagram",
        { username: "acme", repo: "demo", stargazerCount: 1200, diagram },
      ],
      [
        "words",
        {
          username: "an-organisation-with-a-long-name",
          repo: "a-repository-with-a-rather-long-name-that-keeps-going",
          stargazerCount: null,
        },
      ],
    ] as const) {
      const response = await createRepoSocialImage(data);
      expect(response.headers.get("content-type")).toBe("image/png");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
      if (process.env.CARD_PICTURE_OUT)
        await writeFile(`${process.env.CARD_PICTURE_OUT}-${name}.png`, bytes);
    }
  });
});
