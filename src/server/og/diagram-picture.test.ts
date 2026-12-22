import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { ReactElement, ReactNode } from "react";

import type { DiagramGraph } from "~/features/diagram/graph";
import { repoCardElement } from "./cards";
import {
  createDiagramPicture,
  diagramPictureElement,
  pictureBlocks,
  pictureColumns,
  truncate,
} from "./diagram-picture";

const BODY_HEIGHT = 356;

function node(id: string, groupId: string | null, label = `Part ${id}`) {
  return {
    id,
    label,
    type: "service",
    description: null,
    groupId,
    path: null,
    shape: null,
  };
}

function graph(groupSizes: number[], loose = 0): DiagramGraph {
  const groups = groupSizes.map((_, index) => ({
    id: `g${index}`,
    label: `Group ${index}`,
    description: null,
  }));
  const nodes = groupSizes.flatMap((size, group) =>
    Array.from({ length: size }, (_, index) =>
      node(`n${group}_${index}`, `g${group}`),
    ),
  );
  for (let index = 0; index < loose; index += 1)
    nodes.push(node(`loose${index}`, null));
  return { groups, nodes, edges: [] };
}

function columnHeight(column: ReturnType<typeof pictureColumns>["columns"][0]) {
  // Mirrors blockHeight: chrome (padding, border, label) plus lines.
  return (
    column.reduce((total, { block, shown }) => {
      const lines = shown + (shown < block.nodes.length ? 1 : 0);
      return total + 54 + lines * 49 - 9;
    }, 0) +
    (column.length - 1) * 14
  );
}

describe("README diagram picture", () => {
  it("groups parts the way the diagram does, loose parts last", () => {
    const blocks = pictureBlocks(graph([2, 1], 2));
    expect(blocks.map((block) => [block.label, block.nodes.length])).toEqual([
      ["Group 0", 2],
      ["Group 1", 1],
      ["Other parts", 2],
    ]);
  });

  it("names a part by its file when Satori can't draw its name", () => {
    // An Arabic word fails the whole picture ("substFormat: 3 is not yet
    // supported"), which left a broken image in the README.
    const named = graph([2, 1], 0);
    named.groups[0]!.label = "الخادم";
    named.nodes[0]!.label = "التطبيق";
    named.nodes[0]!.path = "src/app/main.py";
    named.nodes[1]!.label = "المستخدم";
    named.nodes[1]!.path = null;
    named.nodes[2]!.label = "数据库 Привет नमस्ते";
    expect(
      pictureBlocks(named).map(({ label, nodes }) => [
        label,
        nodes.map((node) => node.label),
      ]),
    ).toEqual([
      [null, ["main.py"]],
      ["Group 1", ["数据库 Привет नमस्ते"]],
    ]);
  });

  it("puts a diagram without groups in one unlabeled block", () => {
    const blocks = pictureBlocks(graph([], 34));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.label).toBeNull();
    const layout = pictureColumns(blocks);
    // As many parts as the picture holds; the last line counts the rest.
    expect(layout.columns).toEqual([[{ block: blocks[0], shown: 23 }]]);
  });

  it.each([
    [[3], 0],
    [[7, 3, 2, 6], 2],
    [[10, 10, 10, 4], 0],
    [[3, 3, 3, 3, 3, 3, 3, 3, 3, 3], 4],
  ])(
    "fits every column of groups %j (+%i loose) and counts what it leaves out",
    (sizes, loose) => {
      const source = graph(sizes, loose);
      const layout = pictureColumns(pictureBlocks(source));
      expect(layout.columns.length).toBeLessThanOrEqual(4);
      let drawnOrCounted = 0;
      for (const column of layout.columns) {
        expect(columnHeight(column)).toBeLessThanOrEqual(BODY_HEIGHT);
        for (const { block } of column) drawnOrCounted += block.nodes.length;
      }
      expect(drawnOrCounted).toBe(source.nodes.length);
    },
  );

  it("draws with plain fills only: no shadows or filters", () => {
    // Satori draws every box-shadow as a mask the size of the whole picture
    // plus a blur, which took a picture past the Worker's CPU limit.
    const costly: string[] = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object" || !("type" in node)) return;
      const element = node as ReactElement<Record<string, unknown>>;
      if (typeof element.type === "function") {
        walk((element.type as (props: unknown) => ReactNode)(element.props));
        return;
      }
      const style = (element.props.style ?? {}) as Record<string, unknown>;
      for (const property of ["boxShadow", "textShadow", "filter"])
        if (style[property]) costly.push(`${String(element.type)} ${property}`);
      if (element.type === "filter") costly.push("svg filter");
      walk(element.props.children as ReactNode);
    };
    walk(
      diagramPictureElement({
        username: "acme",
        repo: "demo",
        graph: graph([6, 5, 4, 4, 3, 3, 3, 2, 2], 2),
      }),
    );
    walk(
      repoCardElement({
        username: "acme",
        repo: "demo",
        defaultBranch: "main",
        language: "TypeScript",
        stargazerCount: 1200,
        isPrivate: false,
      }),
    );
    expect(costly).toEqual([]);
  });

  it("shortens long labels with an ellipsis", () => {
    expect(truncate("A  very long   label", 8)).toBe("A very…");
    expect(truncate("Short", 8)).toBe("Short");
  });

  it("draws a PNG for the largest diagram the planner may return", async () => {
    const response = await createDiagramPicture({
      username: "acme",
      repo: "a-repository-with-a-rather-long-name",
      graph: {
        ...graph([6, 5, 4, 4, 3, 3, 3, 2, 2], 2),
        edges: [
          {
            from: "n0_0",
            to: "n1_0",
            label: null,
            description: null,
            style: null,
          },
        ],
      },
    });
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toContain("max-age=3600");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    if (process.env.DIAGRAM_PICTURE_OUT)
      await writeFile(process.env.DIAGRAM_PICTURE_OUT, bytes);
  });
});
