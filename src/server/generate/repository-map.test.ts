import { describe, expect, it } from "vitest";
import { buildRepositoryMap } from "./repository-map";
import { createReferenceResolver } from "./source-references";

function mapOf(
  files: Record<string, string>,
  budget = 3_000,
  unread: string[] = [],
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
    size: (path) => files[path]?.length ?? 5_000,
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
      for (let i = 0; i < 40; i++)
        files[`app/${part}/item${i}.ts`] =
          'import { openCore } from "../core";\nopenCore();';
    const map = mapOf(files);
    expect(map.text.length).toBeLessThanOrEqual(3_000);
    const folder = map.entries.indexOf("app/workers") + 1;
    const core = map.entries.indexOf("app/core.ts") + 1;
    expect(folder).toBeGreaterThan(0);
    expect(map.text).toContain(`${folder} app/workers/ 40 files > ${core}`);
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
      if (line === "FOLDERS") break;
      const entry = /^(\d+)\*? (\S+)/.exec(line);
      if (entry)
        expect(map.entries[Number(entry[1]) - 1]).toBe(`${folder}${entry[2]}`);
      else folder = line;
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

  it("is empty for nothing", () => {
    expect(mapOf({}).text).toBe("");
  });
});
