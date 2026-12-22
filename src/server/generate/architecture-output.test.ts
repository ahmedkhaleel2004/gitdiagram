import { zodTextFormat } from "openai/helpers/zod";
import { describe, expect, it } from "vitest";
import {
  architectureOutputSchema,
  architectureRequestSchema,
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
          strength: 4,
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
          strength: 4,
        },
      ],
    ],
    ["src/store/db.ts", []],
  ]),
  projects: [""],
  commons: [],
  isSmall: false,
  leads: new Map(),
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
      {
        entries: ["app.py"],
        links: new Map(),
        projects: [],
        commons: [],
        isSmall: false,
        leads: new Map(),
      },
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

  it("let one part stand for several places", () => {
    const { nodes, edges } = expandArchitectureOutput(
      answer(
        [
          {
            name: "",
            nodes: ["1 | API", "2+3 | Payment adapters", "x1 | Shopper"],
          },
        ],
        ["x1 > 1 pays", "1 > 3 charges card"],
      ),
      {
        entries: ["src/api.ts", "src/pay/stripe.ts", "src/pay/paypal.ts"],
        links: new Map([
          [
            "src/api.ts",
            [
              {
                target: "src/pay/paypal.ts",
                name: "chargeCard",
                isCalled: true,
                weight: 3,
                strength: 4,
              },
            ],
          ],
          ["src/pay/paypal.ts", []],
          ["src/pay/stripe.ts", []],
        ]),
        projects: [""],
        commons: [],
        isSmall: false,
        leads: new Map(),
      },
    );
    expect(nodes.map(({ path }) => path)).toEqual([
      "src/api.ts",
      "src/pay/stripe.ts",
      null,
    ]);
    expect(edges.map(({ to, evidencePath }) => [to, evidencePath])).toEqual([
      ["api", "src/api.ts"],
      ["payment_adapters", "src/api.ts"],
    ]);
  });

  it("open the file that leads a folder, and check arrows by the folder", () => {
    const link = (target: string) => ({
      target,
      name: "mountVolume",
      isCalled: true,
      weight: 3,
      strength: 4,
    });
    const leads = (path: string, named: string, ...others: string[]) =>
      [
        path,
        {
          named,
          all: [named, ...others].map((file, i) => ({
            path: file,
            score: 9 - i,
          })),
        },
      ] as const;
    const kubernetes = {
      entries: ["pkg/kubelet", "pkg/volume", "pkg/controller"],
      links: new Map([
        ["pkg/kubelet/pods.go", [link("pkg/volume/host.go")]],
        ["pkg/volume/host.go", []],
        ["pkg/controller/job.go", [link("pkg/volume/host.go")]],
      ]),
      projects: [""],
      commons: [],
      isSmall: false,
      leads: new Map([
        leads("pkg/kubelet", "pkg/kubelet/kubelet.go", "pkg/kubelet/pods.go"),
        leads("pkg/volume", "pkg/volume/host.go", "pkg/volume/volume.go"),
        leads(
          "pkg/controller",
          "pkg/controller/job.go",
          "pkg/controller/daemon.go",
        ),
      ]),
    };
    const { nodes, edges } = expandArchitectureOutput(
      answer(
        [
          {
            name: "",
            nodes: ["1a | Kubelet", "2 | Volume", "3a | Workload controllers"],
          },
        ],
        // The bare number of a folder is its box, whatever that opens.
        ["1 > 2 mounts volumes", "3a > 2 attaches volumes"],
      ),
      kubernetes,
    );
    expect(nodes.map(({ path }) => path)).toEqual([
      "pkg/kubelet/kubelet.go",
      // Its name leaves no doubt.
      "pkg/volume/volume.go",
      // One controller is not "Workload controllers".
      "pkg/controller",
    ]);
    expect(
      edges.map(({ from, to, evidencePath }) => [from, to, evidencePath]),
    ).toEqual([
      ["kubelet", "volume", "pkg/kubelet/pods.go"],
      ["workload_controllers", "volume", "pkg/controller/job.go"],
    ]);
  });

  it("read a comma before the next arrow as the semicolon it should be", () => {
    const { edges } = expand(
      [{ name: "", nodes: ["1 | API", "x1 | Mail", "x2 | Bank"] }],
      ["1 > x1 sends mail, soon, x2 charges card"],
    );
    expect(edges.map(({ to, label }) => [to, label])).toEqual([
      ["mail", "sends mail, soon"],
      ["bank", "charges card"],
    ]);
  });

  it("read an arrow to a place inside a part as one to that part", () => {
    const { edges } = expandArchitectureOutput(
      answer(
        [{ name: "", nodes: ["1 | Store", "x1 | App"] }],
        ["x1 > 2 saves order"],
      ),
      {
        entries: ["src/store", "src/store/db.ts"],
        links: new Map(),
        projects: [],
        commons: [],
        isSmall: false,
        leads: new Map(),
      },
    );
    expect(edges.map(({ from, to }) => [from, to])).toEqual([["app", "store"]]);
  });

  it("leave out what nothing joins, unless that is most of the answer", () => {
    const joined = expandArchitectureOutput(
      answer(
        [
          {
            name: "",
            nodes: [1, 2, 3, 4, 5, 6].map((n) => `x${n} | Part ${n}`),
          },
        ],
        ["x1 > 1 calls", "x1 > x2 calls; x3 calls; x4 calls; x5 calls"],
      ),
      {
        entries: [],
        links: new Map(),
        projects: [],
        commons: [],
        isSmall: false,
        leads: new Map(),
      },
    );
    expect(joined.nodes.map(({ label }) => label)).not.toContain("Part 6");
    expect(joined.nodes).toHaveLength(5);
  });

  it("leave a failed answer as it is, for its check to refuse", () => {
    const { nodes } = expandArchitectureOutput(
      answer(
        [{ name: "", nodes: ["1 | Models", "2 | User model", "x1 | App"] }],
        ["x1 > 1 loads"],
      ),
      {
        entries: ["app/models", "app/models/user.rb"],
        links: new Map(),
        projects: [],
        commons: [],
        isSmall: false,
        leads: new Map(),
      },
    );
    expect(nodes.map((node) => node.label)).toEqual([
      "Models",
      "User model",
      "App",
    ]);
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

  it("ask for no more arrows than fit, and read an answer that has more", () => {
    const line = "1 > 2 calls; 3 calls; 4 calls";
    const ask = (edges: string[]) =>
      architectureRequestSchema(false).safeParse({
        explanation: "x",
        groups: [{ name: "", nodes: ["1 | A"] }],
        edges,
      }).success;
    expect(ask([line])).toBe(true);
    expect(ask([`${line}; 5 calls`])).toBe(false);
    expect(ask(Array<string>(17).fill(line))).toBe(false);
    expect(() =>
      answer(
        [{ name: "", nodes: ["1 | A"] }],
        Array<string>(17).fill(`${line}; 5 calls`),
      ),
    ).not.toThrow();
  });

  it("ask providers for a strict schema of plain lines", () => {
    const { strict, schema } = zodTextFormat(
      architectureRequestSchema(false),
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
