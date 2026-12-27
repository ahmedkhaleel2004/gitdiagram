import { describe, expect, it, vi } from "vitest";
import { buildRepositoryMap } from "./repository-map";
import { createReferenceResolver } from "./source-references";

function mapOf(
  files: Record<string, string>,
  budget = 3_000,
  unread: string[] = [],
  size = (path: string) => files[path]?.length ?? 5_000,
) {
  const paths = [...Object.keys(files), ...unread];
  const pathTypes = new Map<string, "blob" | "tree">();
  for (const path of paths) {
    pathTypes.set(path, "blob");
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, i) =>
      pathTypes.set(parts.slice(0, i + 1).join("/"), "tree"),
    );
  }
  return buildRepositoryMap({
    texts: new Map(Object.entries(files)),
    sourcePaths: paths,
    pathTypes,
    size,
    nameRank: new Map(),
    resolve: createReferenceResolver(pathTypes),
    budget,
  });
}

describe("the repository map", () => {
  it("numbers files under their folders and names what they use", () => {
    const map = mapOf(
      {
        "main.ts": 'import { runEngine } from "./src/engine";\nrunEngine();',
        "src/engine.ts":
          'import { saveState } from "./store";\nexport function runEngine() { saveState(); }',
        "src/store.ts": "export function saveState() {}",
        "package.json": "{}",
      },
      3_000,
      ["src/later.ts"],
    );
    expect(map.text).toBe(
      [
        "(root)",
        "1* main.ts > 2(runEngine)",
        "src/",
        "2* engine.ts > 4(saveState)",
        "3* later.ts?",
        "4* store.ts",
      ].join("\n"),
    );
    expect(map.entries).toEqual([
      "main.ts",
      "src/engine.ts",
      "src/later.ts",
      "src/store.ts",
    ]);
  });

  it("sums up the folders a large repository is made of", () => {
    const files: Record<string, string> = {
      "app/core.ts": "export function openCore() {}\n".repeat(200),
    };
    for (const part of ["workers", "views", "models"])
      for (let i = 0; i < 400; i++)
        files[`app/${part}/item${i}.ts`] =
          'import { openCore } from "../core";\nopenCore();';
    const map = mapOf(files);
    expect(map.text.length).toBeLessThanOrEqual(3_000);
    const folder = map.entries.indexOf("app/workers") + 1;
    expect(folder).toBeGreaterThan(0);
    // What stands beside its own lines is counted as the rest.
    expect(map.text).toMatch(
      new RegExp(`^app/workers/\\n${folder}\\*? the rest, \\d+ files`, "m"),
    );
  });

  it("gives a huge part no more than its share of the places", () => {
    const files: Record<string, string> = {};
    const add = (folder: string, count: number, size: number) => {
      for (let i = 0; i < count; i++)
        files[`${folder}/part${i}.ts`] = "x".repeat(size);
    };
    add("compiler/src/passes", 80, 20_000);
    add("packages/dom", 12, 8_000);
    add("packages/reconciler", 12, 8_000);
    add("packages/server", 12, 8_000);
    const { entries } = mapOf(files);
    const under = (folder: string) =>
      entries.filter((path) => path.startsWith(folder)).length;
    expect(under("compiler/")).toBeLessThan(entries.length * 0.8);
    for (const name of ["dom", "reconciler", "server"])
      expect(under(`packages/${name}`)).toBeGreaterThan(0);
  });

  it("knows the files that could stand for a folder, and does not name them", () => {
    const files: Record<string, string> = {};
    for (let part = 0; part < 60; part++)
      for (const name of [`part${part}`, "one", "two", "three", "four"])
        files[`pkg/part${part}/${name}.ts`] = "return;".repeat(900);
    const { text, leads } = mapOf(files);
    const [folder, found] = [...leads].find(([, list]) => list.length === 5)!;
    expect(found[0]!.path).toBe(`${folder}/${folder.split("/")[1]}.ts`);
    expect(text).toContain(`${folder.split("/")[1]}/ 5 files`);
    expect(text).not.toContain("one.ts");
  });

  it("does not name a file nobody read or uses, unless hardly any were read", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 110; i++)
      files[`src/view${i}.ts`] = "return;".repeat(30);
    const huge = (path: string) => (path.includes("view") ? 200 : 90_000);
    const entriesOf = (read: Record<string, string>) =>
      mapOf(read, 3_000, ["src/registers.ts"], huge).entries;
    expect(entriesOf(files)).not.toContain("src/registers.ts");
    expect(
      entriesOf(Object.fromEntries(Object.entries(files).slice(0, 28))),
    ).toContain("src/registers.ts");
  });

  it("gives an old copy of a tree one line", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 40; i++) {
      files[`src/area${i % 8}/view${i}.ts`] = "return;".repeat(900);
      files[`legacy/src/area${i % 8}/view${i}.ts`] = "return;".repeat(900);
    }
    const { entries, text } = mapOf(files);
    expect(entries.filter((path) => path.startsWith("legacy"))).toHaveLength(1);
    // Not a part every diagram has to show.
    expect(text).toMatch(/^legacy\/\n\d+ src\//m);
    expect(
      entries.filter((path) => path.startsWith("src")).length,
    ).toBeGreaterThan(20);
  });

  it("knows generated files and tooling from the product", () => {
    const files: Record<string, string> = {
      "src/types_gen.go": `// Code generated by tool. DO NOT EDIT.\n${"x".repeat(90_000)}`,
      "scripts/release.ts": "x".repeat(60_000),
    };
    for (let i = 0; i < 60; i++) files[`src/f${i}/main.ts`] = "x".repeat(9_000);
    const { text } = mapOf(files);
    expect(text).not.toMatch(/\d\* types_gen/);
    expect(text).not.toMatch(/\d\* release/);
  });

  it("fits its budget with every number still right", () => {
    const files = Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => [
        `src/area${i % 20}/module${i}.ts`,
        `import { run${(i + 1) % 400} } from "../area${((i + 1) % 400) % 20}/module${(i + 1) % 400}";\nexport function run${i}() { run${(i + 1) % 400}(); }`,
      ]),
    );
    const map = mapOf(files, 1_500);
    expect(map.text.length).toBeLessThanOrEqual(1_500);
    let folder = "";
    for (const line of map.text.split("\n")) {
      const entry = /^(\d+)\*? (the rest,|\S+)/.exec(line);
      if (entry)
        expect(`${map.entries[Number(entry[1]) - 1]}`).toBe(
          `${folder}${entry[2] === "the rest," ? "" : entry[2]}`.replace(
            /\/$/,
            "",
          ),
        );
      else folder = line === "(root)" ? "" : line;
    }
    for (const [, number] of map.text.matchAll(/ (\d+)\(/g))
      expect(Number(number)).toBeLessThanOrEqual(map.entries.length);
  });

  it("does not depend on the order files arrive in", () => {
    const files: Array<[string, string]> = Array.from(
      { length: 60 },
      (_, i) => [
        `src/m${i}.ts`,
        `import { f${(i * 7) % 60} } from "./m${(i * 7) % 60}";\nexport const f${i} = () => f${(i * 7) % 60}();`,
      ],
    );
    expect(mapOf(Object.fromEntries([...files].reverse())).text).toBe(
      mapOf(Object.fromEntries(files)).text,
    );
  });

  it("lists what most parts use on no line, and says so on its own", () => {
    const files: Record<string, string> = {
      "lib/base.ts": `export function runBase() {}\n${"x".repeat(9_000)}`,
    };
    for (let i = 0; i < 24; i++)
      files[`src/part${i}/main.ts`] =
        `import { runBase } from "../../lib/base";\nimport { run${i + 1} } from "../part${i + 1}/main";\nrunBase(); run${i + 1}();\nexport function run${i}() {}\n${"x".repeat(5_000)}`;
    const { text, commons, entries } = mapOf(files);
    expect(commons).toEqual(["lib/base.ts"]);
    const own = entries.indexOf("lib/base.ts") + 1;
    expect(text).toMatch(new RegExp(`^${own}\\*? base\\.ts < most$`, "m"));
    expect(text).not.toMatch(new RegExp(`[> ]${own}[(]runBase`));
    expect(text).toContain("(run2)");
  });

  it("marks a small program that stands beside a large one", () => {
    const files: Record<string, string> = {
      "server/package.json": "{}",
      "learning/pyproject.toml": "",
    };
    for (let i = 0; i < 60; i++)
      files[`server/src/area${i}/main.ts`] = "x".repeat(30_000);
    for (let i = 0; i < 6; i++) files[`learning/ml/model${i}.py`] = "x = 1";
    expect(mapOf(files).text).toMatch(/\d+\* (?:ml\/|model\d\.py)/);
  });

  it("marks no program that one with a longer name of the same start imports", () => {
    const files: Record<string, string> = {
      "server/package.json": "{}",
      "ml/package.json": "{}",
      "mlops/package.json": "{}",
    };
    for (let i = 0; i < 60; i++) files[`server/src/area${i}/main.ts`] = "x = 1";
    for (let i = 0; i < 6; i++)
      files[`ml/src/model${i}.ts`] = `export function runModel${i}() {}`;
    const size = (path: string) => (path.startsWith("server/") ? 100_000 : 50);
    const markedIn = () =>
      /\d+\* (?:src\/|model\d\.ts)/.test(mapOf(files, 3_000, [], size).text);
    expect(markedIn()).toBe(true);
    files["mlops/run.ts"] =
      'import { runModel0 } from "../ml/src/model0";\nrunModel0();';
    expect(markedIn()).toBe(false);
  });

  it("does twice the work for twice the packages, not four times", () => {
    const work = (packages: number) => {
      const files: Record<string, string> = {};
      for (let i = 0; i < packages; i++) {
        files[`types/p${i}/package.json`] = "{}";
        for (let j = 0; j < 5; j++) files[`types/p${i}/part${j}.ts`] = "x = 1";
      }
      const compared = vi.spyOn(String.prototype, "startsWith");
      try {
        mapOf(files);
        return compared.mock.calls.length;
      } finally {
        compared.mockRestore();
      }
    };
    expect(work(200)).toBeLessThan(3 * work(100));
  });

  it("is empty for nothing", () => {
    expect(mapOf({}).text).toBe("");
  });
});
