import { describe, expect, it } from "vitest";
import { excerptAround, lineOf, namesIn } from "./places";

describe("lineOf", () => {
  it("finds the definition, not an import, a comment or an earlier call", () => {
    const text = [
      "import { run } from './run';",
      "// run is started here",
      "run(1);",
      "export async function run(job) {",
      "}",
    ].join("\n");
    expect(lineOf(text, "run")).toBe(4);
  });

  it("takes the method of the type it is said to belong to", () => {
    const python = [
      "class Globals:",
      "    def pop(self): ...",
      "class AppContext:",
      "    def push(self): ...",
      "    def pop(self): ...",
    ].join("\n");
    expect(lineOf(python, "AppContext.pop")).toBe(5);
    expect(lineOf(python, "Globals.pop")).toBe(2);
    const go = [
      "func (r *Route) Provision(ctx Context) error {",
      "}",
      "func (app *App) Provision(ctx Context) error {",
      "}",
    ].join("\n");
    expect(lineOf(go, "App.Provision")).toBe(3);
  });

  it("prefers a C function's body to its prototype", () => {
    const text = [
      "int processCommand(client *c);",
      "  if (processCommand(c) == C_OK) return;",
      "int processCommand(client *c) {",
    ].join("\n");
    expect(lineOf(text, "processCommand()")).toBe(3);
  });

  it("matches whole names only, and says when there is none", () => {
    expect(lineOf("function runAll() {}", "run")).toBeNull();
    expect(lineOf("anything", "")).toBeNull();
  });
});

it("reads a name with its receiver, however it is written", () => {
  expect(namesIn("(*Server).ServeHTTP()")).toEqual(["Server", "ServeHTTP"]);
  expect(namesIn("Foo::bar")).toEqual(["Foo", "bar"]);
});

describe("excerptAround", () => {
  const text = Array.from({ length: 2_000 }, (_, index) =>
    index === 1_500 ? "function wanted() {" : `  call${index}();`,
  ).join("\n");

  it("leaves a short file whole", () => {
    expect(excerptAround("a\nb", [], 10)).toBe("a\nb");
  });

  it("shows the start and the names asked for, and marks what is left out", () => {
    const excerpt = excerptAround(text, ["wanted"], 4_000);
    expect(excerpt.length).toBeLessThan(4_100);
    expect(excerpt).toContain("call0();");
    expect(excerpt).toContain("function wanted() {\n  call1501();");
    expect(excerpt).toContain("[...]");
  });
});
