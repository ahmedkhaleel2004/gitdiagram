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

describe("compact architecture answers", () => {
  it("expand to the colored, linked graph the site stores", () => {
    const graph = expandArchitectureOutput(
      answer(
        [
          { name: "", nodes: ["request | Request | - | circle"] },
          {
            name: "Job Processing",
            nodes: ["worker | Worker | src/worker.ts"],
          },
        ],
        ["request ~ worker | dispatches"],
      ),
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
          to: "worker",
          label: "dispatches",
          description: null,
          style: "dashed",
          evidencePath: null,
        },
      ],
    });
    expect(
      validateDiagramGraph(graph, buildFileTreeLookup("src/worker.ts")).valid,
    ).toBe(true);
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
    expect(mermaid).toContain("dispatches");
  });

  it("cite the caller for a solid arrow unless another file is named", () => {
    const { edges } = expandArchitectureOutput(
      answer(
        [
          {
            name: "App",
            nodes: [
              "user | User | - | circle",
              "api | API | api.ts",
              "db | DB | db.ts",
            ],
          },
        ],
        [
          "api > db | saves",
          "user > api | calls",
          "user > db | reads | README.md",
        ],
      ),
    );
    expect(edges.map((edge) => edge.evidencePath)).toEqual([
      "api.ts",
      "api.ts",
      "README.md",
    ]);
  });

  it("give every group its own valid id", () => {
    const { groups, nodes } = expandArchitectureOutput(
      answer([
        { name: "2D Core", nodes: ["a | A | a.ts"] },
        { name: "Core", nodes: ["b | B | b.ts"] },
        { name: "核心", nodes: ["c | C | c.ts"] },
        { name: "Core!", nodes: ["d | D | d.ts"] },
        { name: "Core", nodes: ["e | E | e.ts"] },
        { name: "Empty", nodes: [] },
      ]),
    );
    expect(groups.map((group) => group.id)).toEqual([
      "d_core",
      "core",
      "group",
      "core_2",
    ]);
    expect(nodes.map((node) => node.groupId)).toEqual([
      "d_core",
      "core",
      "group",
      "core_2",
      "core",
    ]);
  });

  it("keep the best-connected nodes of an answer with a few too many", () => {
    const names = Array.from({ length: 36 }, (_, i) => `n${i}`);
    const lines = names.map((id) => `${id} | ${id} | -`);
    const { nodes, edges } = expandArchitectureOutput(
      answer(
        [
          { name: "Loose", nodes: ["loose | Loose | -"] },
          { name: "Main", nodes: lines.slice(0, 20) },
          { name: "More", nodes: lines.slice(20) },
        ],
        names.slice(1, 34).map((id) => `n0 > ${id} | calls`),
      ),
    );
    expect(nodes.map((node) => node.id)).toEqual(names.slice(0, 34));
    expect(edges).toHaveLength(33);
  });

  it("keep a part listed twice once, and tell two parts with one id apart", () => {
    const { nodes, edges } = expandArchitectureOutput(
      answer(
        [
          {
            name: "Database",
            nodes: ["orm | ORM | orm.py", "backends | Backends | db/backends"],
          },
          {
            name: "Templates",
            nodes: [
              "engine | Engine | engine.py",
              "backends | Loaders | template/backends",
              "orm | ORM | orm.py",
            ],
          },
          { name: "", nodes: ["user | User | -"] },
        ],
        [
          "orm > backends | queries",
          "engine > backends | loads",
          "user > backends | picks",
        ],
      ),
    );
    expect(nodes.map((node) => [node.id, node.path])).toEqual([
      ["orm", "orm.py"],
      ["backends", "db/backends"],
      ["engine", "engine.py"],
      ["backends_2", "template/backends"],
      ["user", null],
    ]);
    expect(edges.map((edge) => edge.to)).toEqual([
      "backends",
      "backends_2",
      "backends",
    ]);
  });

  it("refuse a line that breaks the format or the stored graph's rules", () => {
    for (const line of [
      "Worker | Worker | a.ts",
      "worker | Worker",
      "worker | Worker | a.ts | blob",
    ])
      expect(() => answer([{ name: "", nodes: [line] }])).toThrow();
    for (const line of ["a -> b | calls", "a > b", "a > b | calls | c | d"])
      expect(() =>
        answer([{ name: "", nodes: ["a | A | -"] }], [line]),
      ).toThrow();
    expect(() =>
      expandArchitectureOutput(
        answer([{ name: "", nodes: [`a | ${"long ".repeat(20)} | -`] }]),
      ),
    ).toThrow();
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
        edges: { maxItems: 48, items: { type: "string" } },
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
