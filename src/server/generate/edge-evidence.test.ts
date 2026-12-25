import { describe, expect, it } from "vitest";
import type { DiagramGraph } from "~/features/diagram/graph";
import { applyEdgeEvidence } from "./edge-evidence";

const node = (id: string, path: string | null) => ({
  id,
  label: id,
  type: "component",
  description: null,
  groupId: null,
  path,
  shape: null,
});
const edge = (
  from: string,
  to: string,
  evidencePath?: string | null,
): DiagramGraph["edges"][number] => ({
  from,
  to,
  label: "calls",
  description: null,
  style: null,
  ...(evidencePath === undefined ? {} : { evidencePath }),
});

const tree = new Set([
  "README.md",
  "Program.cs",
  "SipBridge.cs",
  "SipVoiceAgent.cs",
  "WebClientUpdater.cs",
  "OfficeManager",
  "OfficeManager/game.js",
  "Unread.cs",
]);
const context = {
  readPaths: [
    "Program.cs",
    "SipBridge.cs",
    "SipVoiceAgent.cs",
    "WebClientUpdater.cs",
  ],
  references: {
    "Program.cs": ["SipBridge.cs", "WebClientUpdater.cs"],
    "SipBridge.cs": ["SipVoiceAgent.cs"],
    "SipVoiceAgent.cs": [],
    "WebClientUpdater.cs": [],
  },
};
const graph = (edges: DiagramGraph["edges"]): DiagramGraph => ({
  groups: [],
  nodes: [
    node("host", "Program.cs"),
    node("sip", "SipBridge.cs"),
    node("voice", "SipVoiceAgent.cs"),
    node("updater", "WebClientUpdater.cs"),
    node("office", "OfficeManager"),
    node("unread", "Unread.cs"),
    node("caller", null),
  ],
  edges,
});

describe("edge evidence", () => {
  it("keeps citations the model was shown and that belong to the relationship", () => {
    const result = applyEdgeEvidence(
      graph([
        edge("sip", "voice", "SipBridge.cs"),
        edge("caller", "sip", "README.md"),
        // Program.cs constructs both sides: the wiring file shows the link.
        edge("sip", "updater", "Program.cs"),
      ]),
      context,
      tree,
    );
    expect(result.graph.edges.map((entry) => entry.evidencePath)).toEqual([
      "SipBridge.cs",
      "README.md",
      "Program.cs",
    ]);
    expect(result.strippedEvidenceCount).toBe(0);
    expect(result.filledEvidenceCount).toBe(0);
  });

  it("drops citations of unread files and of files unrelated to either side", () => {
    const result = applyEdgeEvidence(
      graph([
        edge("updater", "office", "Unread.cs"),
        edge("updater", "office", "SipVoiceAgent.cs"),
      ]),
      context,
      tree,
    );
    // Nothing read connects the updater to OfficeManager, so nothing is filled.
    expect(result.graph.edges.map((entry) => entry.evidencePath)).toEqual([
      null,
      null,
    ]);
    expect(result.strippedEvidenceCount).toBe(2);
    expect(result.filledEvidenceCount).toBe(0);
  });

  it("fills an uncited edge from the reference lists, in either direction", () => {
    const result = applyEdgeEvidence(
      graph([
        edge("sip", "voice", null),
        // A returned result: the reference runs the other way.
        edge("voice", "sip"),
        edge("host", "host"),
        edge("caller", "sip", null),
      ]),
      context,
      tree,
    );
    expect(result.graph.edges.map((entry) => entry.evidencePath)).toEqual([
      "SipBridge.cs",
      "SipBridge.cs",
      "Program.cs",
      null,
    ]);
    expect(result.filledEvidenceCount).toBe(3);
  });

  it("returns the same graph object when nothing changes", () => {
    const input = graph([edge("sip", "voice", "SipBridge.cs")]);
    expect(applyEdgeEvidence(input, context, tree).graph).toBe(input);
  });

  it("drops an arrow the caller's own file contradicts, never a node's last one", () => {
    const result = applyEdgeEvidence(
      graph([
        edge("host", "sip", "Program.cs"),
        edge("host", "updater", "Program.cs"),
        edge("sip", "voice", "SipBridge.cs"),
        // SipBridge.cs was read in full and never mentions the updater.
        edge("sip", "updater", "SipBridge.cs"),
        // The README may show what the code read does not.
        edge("host", "voice", "README.md"),
      ]),
      context,
      tree,
    );
    expect(result.graph.edges.map(({ from, to }) => `${from} ${to}`)).toEqual([
      "host sip",
      "host updater",
      "sip voice",
      "host voice",
    ]);
    expect(result.contradictedEdgeCount).toBe(1);
    const alone = applyEdgeEvidence(
      graph([edge("sip", "updater", "SipBridge.cs")]),
      context,
      tree,
    );
    expect(alone.graph.edges).toMatchObject([
      { from: "sip", to: "updater", style: "dashed", evidencePath: null },
    ]);
  });

  it.each(["server/index.ts", "server/mod.ts"])(
    "keeps an arrow through the module file %s",
    (module) => {
      const input: DiagramGraph = {
        groups: [],
        nodes: [
          node("main", "server/main.ts"),
          node("auth", "server/auth.ts"),
          node("db", "server/db.ts"),
        ],
        edges: [edge("main", "auth"), edge("main", "db"), edge("auth", "db")],
      };
      const files = ["server/main.ts", "server/auth.ts", "server/db.ts"];
      const result = applyEdgeEvidence(
        input,
        {
          readPaths: files,
          references: {
            "server/main.ts": [module],
            "server/auth.ts": ["server/db.ts"],
          },
        },
        new Set([...files, module]),
      );
      expect(result.contradictedEdgeCount).toBe(0);
      expect(result.graph.edges).toHaveLength(3);
    },
  );

  it("leaves alone parts that talk without importing each other", () => {
    const files = [
      "web/api.ts",
      "server/app.ts",
      "web/main.ts",
      "go/a.go",
      "go/b.go",
      "go/c.go",
    ];
    const input: DiagramGraph = {
      groups: [],
      nodes: files.map((path) => node(path.replace(/\W/g, "_"), path)),
      edges: [
        edge("web_api_ts", "server_app_ts", "web/api.ts"),
        edge("go_a_go", "go_c_go", "go/a.go"),
      ],
    };
    const result = applyEdgeEvidence(
      input,
      {
        readPaths: files,
        references: { "web/api.ts": ["web/main.ts"], "go/a.go": ["go/b.go"] },
      },
      new Set(files),
    );
    expect(result.graph).toBe(input);
  });
});
