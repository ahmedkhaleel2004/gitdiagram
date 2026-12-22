import { describe, expect, it } from "vitest";
import {
  architectureOutputSchema,
  expandArchitectureOutput,
} from "./architecture-output";
import { toTaggedMessage } from "./format";
import {
  getArchitecturePrompt,
  SYSTEM_FIRST_PROMPT,
  SYSTEM_GRAPH_PROMPT,
} from "./prompts";
import { formatSourceIndex } from "./source-context";

const SYSTEM_ARCHITECTURE_PROMPT = getArchitecturePrompt(
  "deepseekv4.1-flash-1214",
);

describe("evidence and coverage instructions", () => {
  it.each([
    ["single-pass architecture", SYSTEM_ARCHITECTURE_PROMPT],
    ["two-pass explanation", SYSTEM_FIRST_PROMPT],
  ])(
    "tells the %s model what the source index is and when to cite",
    (_, prompt) => {
      expect(prompt).toContain("SOURCE INDEX");
      expect(prompt).toMatch(/README/);
      expect(prompt).toMatch(/names, folders/);
      // Coverage of core modules, and implementing files over barrels.
      expect(prompt).toMatch(/every CORE MODULES file/);
      expect(prompt).toMatch(/mod\.rs, __init__\.py, index\.ts/);
    },
  );

  it("has the single-pass model name the file that shows an edge and mark unverified ones", () => {
    expect(SYSTEM_ARCHITECTURE_PROMPT).toMatch(/Prefer leaving an edge out/);
    expect(SYSTEM_ARCHITECTURE_PROMPT).toMatch(/not shown may be drawn dashed/);
  });

  it("has the graph planner copy the brief's evidence and mark inferred edges", () => {
    expect(SYSTEM_FIRST_PROMPT).toMatch(/evidence: <exact file path>/);
    expect(SYSTEM_FIRST_PROMPT).toMatch(/evidence: none \(inferred\)/);
    expect(SYSTEM_GRAPH_PROMPT).toContain("evidencePath");
    expect(SYSTEM_GRAPH_PROMPT).toMatch(/inferred as dashed/);
  });

  it("tells only GPT-6 Luna how many parts to draw", () => {
    expect(getArchitecturePrompt("gpt-6-luna")).toMatch(
      /needs 18-24 meaningful components/,
    );
    expect(SYSTEM_ARCHITECTURE_PROMPT).toMatch(/there is no count quota/);
  });

  it("adds the rules for a small repository at the end, and only there", () => {
    for (const model of ["gpt-6-luna", "deepseekv4.1-flash-1214"]) {
      const usual = getArchitecturePrompt(model);
      expect(getArchitecturePrompt(model, true).startsWith(usual)).toBe(true);
      expect(getArchitecturePrompt(model, true)).toMatch(/3-8 nodes/);
      expect(usual).not.toMatch(/3-8 nodes/);
    }
  });

  it("shows the single-pass model an example its own format accepts", () => {
    const example = /^Example: (\{.*\})$/m.exec(SYSTEM_ARCHITECTURE_PROMPT);
    const graph = expandArchitectureOutput(
      architectureOutputSchema.parse(JSON.parse(example![1]!)),
    );
    expect(graph.nodes).toHaveLength(5);
    expect(graph.edges[0]?.evidencePath).toBe("README.md");
  });

  it("puts the source index at the top of the model's source files", () => {
    const index = formatSourceIndex(
      [
        {
          path: "src/main.rs",
          status: "read",
          references: ["src/network/proxy.rs"],
          names: new Map([["src/network/proxy.rs", "init_routes"]]),
        },
        { path: "src/network/proxy.rs", status: "not read" },
      ],
      500,
    );
    expect(toTaggedMessage({ source_files: index })).toBe(
      [
        "<source_files>",
        "SOURCE INDEX",
        "[src/]",
        "main.rs -> proxy.rs(init_routes)",
        "NOT READ",
        "src/network/: proxy.rs",
        "END SOURCE INDEX",
        "</source_files>",
      ].join("\n"),
    );
  });
});
