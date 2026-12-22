import { zodTextFormat } from "openai/helpers/zod";
import { describe, expect, it } from "vitest";
import {
  architectureOutputSchema,
  expandArchitectureOutput,
  readArchitectureProgress,
} from "./architecture-output";
import {
  buildFileTreeLookup,
  compileDiagramGraph,
  validateDiagramGraph,
} from "./graph";

const answer = (
  groups: Array<{ name: string; nodes: string[] }>,
  edges: string[] = [],
) =>
  architectureOutputSchema.parse({
    explanation: "How it works.",
    groups,
    edges,
  });
const map = {
  entries: ["src/api.ts", "src/worker.ts", "src/store"],
  links: new Map([
    [
      "src/api.ts",
      [
        {
          target: "src/worker.ts",
          name: "startJob",
          isCalled: true,
          weight: 3,
        },
      ],
    ],
    [
      "src/worker.ts",
      [
        {
          target: "src/store/db.ts",
          name: "saveJob",
          isCalled: true,
          weight: 3,
        },
      ],
    ],
    ["src/store/db.ts", []],
  ]),
};
const expand = (...params: Parameters<typeof answer>) =>
  expandArchitectureOutput(answer(...params), map);

describe("compact architecture answers", () => {
  it("expand to the colored, linked graph the site stores", () => {
    const graph = expand(
      [
        { name: "", nodes: ["x1 | Request | circle"] },
        { name: "Job Processing", nodes: ["1 | API", "2 | Worker"] },
      ],
      ["x1 > 1 calls", "1 > 2 starts job"],
    );
    expect(graph).toEqual({
      groups: [
        { id: "job_processing", label: "Job Processing", description: null },
      ],
      nodes: [
        {
          id: "request",
          label: "Request",
          type: "component",
          description: null,
          groupId: null,
          path: null,
          shape: "circle",
        },
        {
          id: "api",
          label: "API",
          type: "component",
          description: null,
          groupId: "job_processing",
          path: "src/api.ts",
          shape: "box",
        },
        {
          id: "worker",
          label: "Worker",
          type: "component",
          description: null,
          groupId: "job_processing",
          path: "src/worker.ts",
          shape: "box",
        },
      ],
      edges: [
        {
          from: "request",
          to: "api",
          label: "calls",
          description: null,
          style: "solid",
          evidencePath: "src/api.ts",
        },
        {
          from: "api",
          to: "worker",
          label: "starts job",
          description: null,
          style: "solid",
          evidencePath: "src/api.ts",
        },
      ],
    });
    const tree = "src/api.ts\nsrc/worker.ts";
    expect(validateDiagramGraph(graph, buildFileTreeLookup(tree)).valid).toBe(
      true,
    );
    const mermaid = compileDiagramGraph({
      graph,
      username: "owner",
      repo: "repo",
      branch: "main",
      pathTypes: new Map([["src/worker.ts", "blob"]]),
    });
    expect(mermaid).toContain("fill:#");
    expect(mermaid).toContain(
      "https://github.com/owner/repo/blob/main/src/worker.ts",
    );
    expect(mermaid).toContain("starts job");
  });

  it("read every arrow of a caller, dashed ones and loose spacing too", () => {
    const { edges } = expandArchitectureOutput(
      {
        groups: [
          {
            name: "",
            nodes: ["1 | API", "2 | Worker", "3 | Store", "x1 | Mail"],
          },
        ],
        edges: [
          "1 > 2 starts job; ~x1 sends mail ;  x1 again",
          "2 > 3 saves job",
        ],
      },
      map,
    );
    expect(
      edges.map(({ from, to, label, style, evidencePath }) => [
        `${from} ${to}`,
        label,
        style,
        evidencePath,
      ]),
    ).toEqual([
      ["api worker", "starts job", "solid", "src/api.ts"],
      ["api mail", "sends mail", "dashed", null],
      // The file inside the folder's own caller shows it.
      ["worker store", "saves job", "solid", "src/worker.ts"],
    ]);
  });

  it("give groups and parts ids of their own", () => {
    const { groups, nodes } = expand([
      { name: "2D Core", nodes: ["x1 | Core"] },
      { name: "Core", nodes: ["x2 | Core"] },
      { name: "核心", nodes: ["x3 | 核"] },
      { name: "Core", nodes: ["x4 | End"] },
      { name: "Empty", nodes: [] },
    ]);
    expect(groups.map((group) => group.id)).toEqual([
      "d_core",
      "core",
      "group",
    ]);
    expect(nodes.map((node) => [node.id, node.groupId])).toEqual([
      ["core_2", "d_core"],
      ["core_3", "core"],
      ["part", "group"],
      ["end", "core"],
    ]);
  });

  it("keep the best-connected nodes of an answer with a few too many", () => {
    const lines = Array.from({ length: 36 }, (_, i) => `x${i} | Part ${i}`);
    const { nodes, edges } = expand(
      [
        { name: "Loose", nodes: ["x99 | Loose"] },
        { name: "Main", nodes: lines.slice(0, 20) },
        { name: "More", nodes: lines.slice(20) },
      ],
      [
        `x0 > ${lines
          .slice(1, 34)
          .map((_, i) => `x${i + 1} calls`)
          .join("; ")}`,
      ],
    );
    expect(nodes).toHaveLength(34);
    expect(nodes.some((node) => node.label === "Loose")).toBe(false);
    expect(edges).toHaveLength(33);
  });

  it("open a lone file into parts, and keep a part the map has no place for", () => {
    const { nodes } = expandArchitectureOutput(
      answer([{ name: "", nodes: ["1 | Window", "1b | Search", "3 | Table"] }]),
      { entries: ["app.py"], links: new Map() },
    );
    expect(nodes.map((node) => node.path)).toEqual([
      "app.py",
      "app.py",
      "app.py",
    ]);
    expect(expand([{ name: "", nodes: ["9 | Ratings"] }]).nodes[0]!.path).toBe(
      null,
    );
  });

  it("leave out a file nothing joins beside its own folder", () => {
    const { nodes } = expandArchitectureOutput(
      answer(
        [{ name: "", nodes: ["1 | Models", "2 | User model", "x1 | App"] }],
        ["x1 > 1 loads"],
      ),
      { entries: ["app/models", "app/models/user.rb"], links: new Map() },
    );
    expect(nodes.map((node) => node.label)).toEqual(["Models", "App"]);
  });

  it("refuse a line that breaks the format, and shorten a long name", () => {
    for (const line of ["api | API", "1", "1 | API | blob", "1 | A | box | x"])
      expect(() => answer([{ name: "", nodes: [line] }])).toThrow();
    for (const line of ["1 -> 2 calls", "1 > 2", "1 > 2 calls; 3 > 1 calls"])
      expect(() => answer([{ name: "", nodes: ["1 | A"] }], [line])).toThrow();
    const [node] = expand([
      { name: "", nodes: [`1 | ${"long ".repeat(20)}`] },
    ]).nodes;
    expect(node!.label.length).toBeLessThanOrEqual(72);
  });

  it("ask providers for a strict schema of plain lines", () => {
    const { strict, schema } = zodTextFormat(
      architectureOutputSchema,
      "repository_architecture",
    );
    expect(strict).toBe(true);
    expect(schema).toMatchObject({
      required: ["explanation", "groups", "edges"],
      additionalProperties: false,
      properties: {
        groups: {
          items: {
            required: ["name", "nodes"],
            additionalProperties: false,
            properties: { nodes: { items: { type: "string" } } },
          },
        },
        edges: { items: { type: "string" } },
      },
    });
  });
});

describe("streaming architecture overview", () => {
  it("decodes every possible chunk boundary without leaking JSON or graph content", () => {
    const expected =
      'Routes call "workers".\nWindows path: C:\\repo. Unicode: ✨';
    const encoded = JSON.stringify({
      explanation: expected,
      groups: [{ name: "hidden", nodes: [] }],
    }).replace("✨", "\\u2728");
    let previous = "";
    for (let end = 0; end <= encoded.length; end++) {
      const progress = readArchitectureProgress(encoded.slice(0, end));
      expect(expected.startsWith(progress.text)).toBe(true);
      expect(progress.text.startsWith(previous)).toBe(true);
      previous = progress.text;
    }
    expect(readArchitectureProgress(encoded)).toEqual({
      text: expected,
      complete: true,
    });
  });
  it("does not treat quoted graph keys or escaped quotes as a field boundary", () => {
    const text = 'The "graph": { value is documentation, not a control field.';
    expect(
      readArchitectureProgress(
        JSON.stringify({ explanation: text, groups: [] }),
      ),
    ).toEqual({ text, complete: true });
    expect(
      readArchitectureProgress('{"graph":{},"explanation":"late"}'),
    ).toEqual({ text: "", complete: false });
  });
});
