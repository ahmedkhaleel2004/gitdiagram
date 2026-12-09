import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const mermaidDist = path.join(process.cwd(), "node_modules/mermaid/dist");

describe("loadDiagramRenderer", () => {
  it("fetches ahead the very files Mermaid loads for a flowchart and ELK", () => {
    const source = readFileSync(
      path.join(__dirname, "load-diagram-renderer.ts"),
      "utf8",
    );
    const asked = [
      ...source.matchAll(
        /import\("mermaid\/dist\/chunks\/mermaid\.core\/([^"]+)"\)/g,
      ),
    ].map((match) => match[1]!);
    const flowchart = asked.find((name) => name.startsWith("flowDiagram-"));
    const elk = asked.find((name) => name.startsWith("elk-"));
    expect(asked).toHaveLength(2);
    // Mermaid's entry imports the flowchart; its layout registry, ELK. A
    // Mermaid upgrade renames both: copy the new names from these files.
    const entry = readFileSync(
      path.join(mermaidDist, "mermaid.core.mjs"),
      "utf8",
    );
    expect(entry).toContain(`import("./chunks/mermaid.core/${flowchart}")`);
    const chunks = path.join(mermaidDist, "chunks/mermaid.core");
    const loadsElk = readdirSync(chunks)
      .filter((name) => name.endsWith(".mjs"))
      .some((name) =>
        readFileSync(path.join(chunks, name), "utf8").includes(
          `import("./${elk}")`,
        ),
      );
    expect(loadsElk).toBe(true);
  });
});
