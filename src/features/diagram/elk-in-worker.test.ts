import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { sendable, writeBack } from "./elk-in-worker";

describe("ELK in a worker", () => {
  it("sends the graph's data, not what a worker cannot copy", () => {
    const shared = { x: 1 };
    const graph = {
      id: "root",
      intersect: () => 0,
      children: [
        { id: "a", shape: shared },
        { id: "b", shape: shared },
      ],
    };
    const sent = sendable(graph) as typeof graph;
    expect(sent).toEqual({
      id: "root",
      children: [
        { id: "a", shape: { x: 1 } },
        { id: "b", shape: { x: 1 } },
      ],
    });
    // Shared stays shared, so ELK sees the same structure.
    expect(sent.children[0]!.shape).toBe(sent.children[1]!.shape);
    expect(() => structuredClone(sent)).not.toThrow();
  });

  it("writes the layout into the caller's own objects, as ELK did in place", () => {
    const intersect = () => 0;
    const node = { id: "a", width: 10, intersect, gone: 1 };
    const edge = { id: "e", sources: ["a"] };
    const graph = { id: "root", children: [node], edges: [edge] };
    const sent = sendable(graph);
    const laidOut = {
      id: "root",
      x: 0,
      children: [{ id: "a", width: 10, x: 5, y: 7 }],
      edges: [
        { id: "e", sources: ["a"], sections: [{ startPoint: { x: 1 } }] },
      ],
    };
    writeBack(graph, sent, laidOut);
    // The same objects, now laid out.
    expect(graph.children[0]).toBe(node);
    expect(graph.edges[0]).toBe(edge);
    expect(node).toEqual({ id: "a", width: 10, x: 5, y: 7, intersect });
    expect(edge).toEqual({
      id: "e",
      sources: ["a"],
      sections: [{ startPoint: { x: 1 } }],
    });
    expect(graph).toMatchObject({ x: 0 });
  });

  it("is what Mermaid's ELK import resolves to in the browser build", () => {
    // next.config.js aliases this path; if Mermaid ever imports ELK by
    // another, ELK quietly moves back onto the page's thread.
    const chunks = path.join(
      process.cwd(),
      "node_modules/mermaid/dist/chunks/mermaid.core",
    );
    const importsBundledElk = readdirSync(chunks)
      .filter((name) => name.startsWith("elk-") && name.endsWith(".mjs"))
      .some((name) =>
        readFileSync(path.join(chunks, name), "utf8").includes(
          'from "elkjs/lib/elk.bundled.js"',
        ),
      );
    expect(importsBundledElk).toBe(true);
    const config = readFileSync(
      path.join(process.cwd(), "next.config.js"),
      "utf8",
    );
    expect(config).toContain('"elkjs/lib/elk.bundled.js": {');
    expect(config).toContain(
      'browser: "./src/features/diagram/elk-in-worker.ts"',
    );
  });
});
