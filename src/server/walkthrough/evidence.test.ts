import { expect, it } from "vitest";
import { evidenceFor } from "./evidence";

const texts = new Map([
  ["src/run.ts", "export function run() {\n  step();\n  store();\n}\n"],
  ["src/main.ts", 'import { run } from "./run";\nboot();\nrun();\n'],
  ["src/step.ts", "export function step() {\n  return 1;\n}\n"],
]);

it("shows what a claim cites and names, whole, with where it is used", () => {
  const evidence = evidenceFor(
    [
      {
        title: "Run",
        text: "It calls `step` first.",
        at: [{ path: "src/run.ts", name: "run", line: 1 }],
      },
    ],
    texts,
    ["src/run.ts", "src/step.ts"],
  );
  expect(evidence).toContain("  step();\n  store();\n}");
  expect(evidence).toContain("\nsrc/main.ts:3: run();");
  expect(evidence).toContain("FILE src/step.ts, from line 1");
  expect(evidence).not.toContain("import { run }");
});
