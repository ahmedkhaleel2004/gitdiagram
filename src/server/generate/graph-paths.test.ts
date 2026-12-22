import { describe, expect, it } from "vitest";
import type { DiagramGraph } from "~/features/diagram/graph";
import { completeGraphPaths } from "./graph-paths";

const nodeFixture = (id: string, path: string | null) => ({
  id,
  label: id,
  type: "component",
  description: null,
  groupId: null,
  path,
  shape: null,
});

describe("paths of a compact answer", () => {
  it("cites the repository's README by its real name", () => {
    const graph: DiagramGraph = {
      groups: [],
      nodes: [nodeFixture("a", null), nodeFixture("b", null)],
      edges: [
        {
          from: "a",
          to: "b",
          label: "calls",
          description: null,
          style: null,
          evidencePath: "README.md",
        },
      ],
    };
    const cite = (paths: string[]) =>
      completeGraphPaths(graph, new Set(paths), []).edges[0]?.evidencePath;
    expect(cite(["readme.rst", "docs/README.md"])).toBe("readme.rst");
    expect(cite(["README.md", "README.txt"])).toBe("README.md");
  });

  it("completes a file named by its ending when it is clear which one is meant", () => {
    const paths = new Set([
      "a/view.ts",
      "b/view.ts",
      "b/index.ts",
      "c/run.ts",
      "c/core/app.ts",
      "c/app.ts",
    ]);
    const complete = (path: string, listed: string[] = []) =>
      completeGraphPaths(
        { groups: [], nodes: [nodeFixture("n", path)], edges: [] },
        paths,
        listed,
      ).nodes[0]?.path;
    expect(complete("run.ts")).toBe("c/run.ts");
    expect(complete("b/view.ts")).toBe("b/view.ts");
    expect(complete("view.ts")).toBe("view.ts");
    // The one the model was shown wins over one it never saw.
    expect(complete("view.ts", ["b/view.ts", "b/view.ts"])).toBe("b/view.ts");
    // Of two it was shown, the one most of the files read name.
    const often = ["a/view.ts", "b/view.ts", "b/view.ts", "b/view.ts"];
    expect(complete("view.ts", often)).toBe("b/view.ts");
    expect(complete("view.ts", often.slice(0, 3))).toBe("view.ts");
    expect(complete("ew.ts")).toBe("ew.ts");
    expect(complete("app.ts")).toBe("c/app.ts");
    expect(complete("core/app.ts")).toBe("c/core/app.ts");
    // A folder it got wrong, for a file it was shown.
    expect(complete("c/lib/run.ts", ["c/run.ts"])).toBe("c/run.ts");
    expect(complete("d/lib/run.ts", ["c/run.ts"])).toBe("d/lib/run.ts");
    expect(complete("c/lib/run.ts")).toBe("c/lib/run.ts");
  });
});
