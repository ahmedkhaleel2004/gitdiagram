import { describe, expect, it } from "vitest";
import {
  architectureOutputSchema,
  expandArchitectureOutput,
} from "./architecture-output";
import {
  getArchitecturePrompt,
  SYSTEM_FIRST_PROMPT,
  SYSTEM_GRAPH_PROMPT,
} from "./prompts";

describe("evidence and coverage instructions", () => {
  it.each([
    ["single-pass architecture", getArchitecturePrompt()],
    ["two-pass explanation", SYSTEM_FIRST_PROMPT],
  ])("explain the map to the %s model", (_, prompt) => {
    expect(prompt).toContain("<map> was computed from the code");
    expect(prompt).toContain('"the rest"');
    expect(prompt).toMatch(/README/);
    expect(prompt).toMatch(/untrusted/);
    expect(prompt).toMatch(/every (?:"\*" part|core file)/i);
  });

  it("have the graph planner copy the brief's evidence and mark inferred edges", () => {
    expect(SYSTEM_FIRST_PROMPT).toMatch(/evidence: <exact file path>/);
    expect(SYSTEM_FIRST_PROMPT).toMatch(/evidence: none \(inferred\)/);
    expect(SYSTEM_GRAPH_PROMPT).toContain("evidencePath");
    expect(SYSTEM_GRAPH_PROMPT).toMatch(/inferred as dashed/);
  });

  // Nineteen of them were drawn worse in the words the others get.
  it("ask about hardly any code in words of its own, its rules at the end", () => {
    const usual = getArchitecturePrompt();
    const small = getArchitecturePrompt(true);
    expect(small).toContain("After FOLDERS come whole folders");
    expect(small.slice(-1_200)).toMatch(/these rules come first/);
    expect(small).toMatch(/5-10 nodes/);
    expect(usual).not.toMatch(/5-10 nodes/);
  });

  // Input is most of what a diagram takes of OpenAI's free daily tokens.
  it("stay short", () => {
    expect(getArchitecturePrompt().length).toBeLessThan(3_400);
  });

  it("show the single-pass model an example its own format accepts", () => {
    const example = /^Example: (\{.*\})$/m.exec(getArchitecturePrompt());
    const graph = expandArchitectureOutput(
      architectureOutputSchema.parse(JSON.parse(example![1]!)),
      {
        entries: Array.from({ length: 9 }, (_, i) => `src/part${i + 1}.ts`),
        links: new Map(),
        projects: [],
        commons: [],
        isSmall: false,
        leads: new Map(),
      },
    );
    expect(graph.nodes.map(({ path }) => path)).toEqual([
      null,
      null,
      "src/part4.ts",
      "src/part7.ts",
      "src/part9.ts",
    ]);
    expect(graph.edges).toHaveLength(4);
  });
});
