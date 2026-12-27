import { describe, expect, it } from "vitest";
import type { RepositoryPathType } from "./github";
import { isArchitectureSource } from "./repository-context";
import { condenseSource, excerptSource } from "./source-excerpt";
import { createReferenceResolver } from "./source-references";
import { linkFiles } from "./source-symbols";

// The work of a run grows with what it reads, and no faster.

const KB = 1024;
const repeat = (unit: string) => (length: number) =>
  unit.repeat(Math.ceil(length / unit.length));
const around =
  (before: string, unit: string, after = "") =>
  (length: number) =>
    before + repeat(unit)(length) + after;

const references = (path: string) => (text: string) =>
  createReferenceResolver(
    new Map<string, RepositoryPathType>([
      [path, "blob"],
      ["a/Other.java", "blob"],
      ["src/lib.rs", "blob"],
    ]),
  )(path, text);
const condensed = (path: string) => (text: string) =>
  condenseSource(text, path);
const excerpt = (text: string) => excerptSource(text, 5_000);
const links = (path: string) => (text: string) =>
  linkFiles(new Map([[path, text]]), () => []);

type Case = [string, (text: string) => unknown, (length: number) => string];

// Time grows with the length of the text.
const GROWING: Case[] = [
  ["Java comments", references("a/A.java"), repeat("/* ")],
  ["JavaScript imports", references("a.ts"), around("from", " ")],
  ["Python import lists", references("a.py"), repeat("from a import (\n")],
  ["Python relative imports", references("a.py"), around("from ", ".", "!")],
  ["Python imports", references("a.py"), around("from", " ", "x")],
  ["Python type checks", references("a.py"), repeat("if TYPE_CHECKING:\r")],
  ["Rust paths", references("a.rs"), repeat("self::")],
  ["long Rust paths", references("a.rs"), around("crate", "::a")],
  ["Rust visibility", references("a.rs"), repeat("pub(\n")],
  [
    "Rust visibility with an end",
    references("a.rs"),
    around("", "pub(\n", ")"),
  ],
  ["Rust crate names", references("a.rs"), around("use ", "a_", ";")],
  ["Go import blocks", references("a.go"), repeat("import (\n")],
  ["long Go imports", references("a.go"), around('import "a.b', "/a", '"')],
  ["PHP requires", references("a.php"), around("require", " ")],
  ["Ruby requires", references("a.rb"), around("require", " ")],
  [
    "Ruby relative requires",
    references("a.rb"),
    around("require_relative", " "),
  ],
  ["Go receivers", links("a.go"), repeat("func (")],
  ["JavaScript exports", links("a.js"), repeat("export\r")],
  ["pictures in a page", condensed("a.html"), repeat("<svg>")],
  ["import lists of an excerpt", excerpt, repeat("import{\n")],
  [
    "renamed imports of an excerpt",
    excerpt,
    around("import {a", " ", "b} from 'x'"),
  ],
  ["calls of an excerpt", excerpt, repeat("a$")],
  ["deep paths", isArchitectureSource, repeat("a/")],
  ["long file names", isArchitectureSource, around("", "_test.", "/")],
];

// And stays small for each character.
const SMALL: Case[] = [
  ["type imports", references("a.ts"), around("import type", " ")],
  ["page comments", condensed("a.html"), repeat("<!--")],
  ["docstrings", condensed("a.py"), repeat('"""a\n')],
  ["block comments", condensed("a.js"), repeat("/*\n")],
];

const list = (count: number, write: (index: string) => string) =>
  Array.from({ length: count }, (_, index) => write(index.toString(36)));

// Lookups across files: time grows with what is looked up, not with its product.
const ACROSS: Array<
  [string, () => { files: Map<string, string>; tree: string[] }]
> = [
  [
    "the imports and names of a Go file",
    () => ({
      files: new Map([
        [
          "a/a.go",
          `${list(12_000, (i) => `p.N${i}`).join(" ")}\n${'"p"\n'.repeat(12_000)}`,
        ],
      ]),
      tree: [],
    }),
  ],
  [
    "names that many files declare",
    () => {
      const names = list(400, (i) => `n_${i}`);
      const declared = names.map((name) => `def ${name}\n`).join("");
      const used = names
        .map((name) => `${name}(`)
        .join("")
        .repeat(6);
      return {
        files: new Map([
          ...list(700, (i) => `a/${i}.py`).map((p) => [p, declared] as const),
          ...list(700, (i) => `b/${i}.py`).map((p) => [p, used] as const),
        ]),
        tree: [],
      };
    },
  ],
  [
    "modules with one common name",
    () => ({
      files: new Map([
        ["a/a.py", list(30_000, (i) => `import q${i}.index\n`).join("")],
      ]),
      tree: list(60_000, (i) => `s/${i}/index.py`),
    }),
  ],
  [
    "crates named by their last part",
    () => ({
      files: new Map([
        ["a/a.rs", list(15_000, (i) => `use a_b_c${i}::X;\n`).join("")],
      ]),
      tree: list(5_000, (i) => `c/${i}/src/lib.rs`),
    }),
  ],
  [
    "many long files",
    () => ({
      files: new Map([
        ...list(8, (i) => `a/${i}.ts`).map(
          (path) => [path, repeat("import{")(500 * KB)] as const,
        ),
        ...list(8, (i) => `a/${i}.go`).map(
          (path) => [path, repeat("func (")(250 * KB)] as const,
        ),
      ]),
      tree: [],
    }),
  ],
  [
    "names behind index files",
    () => {
      const names = list(100, (i) => `Nn_${i}`);
      const declared = names.map((name) => `export const ${name} = 1;\n`);
      const indexes = list(40, (i) => i);
      const used =
        `import { ${names.join(", ")} } from "../p";\n` +
        indexes.map((i) => `import "../b/${i}";\n`).join("");
      return {
        files: new Map([
          ...list(800, (i) => `p/${i}.ts`).map(
            (path) => [path, declared.join("")] as const,
          ),
          ...indexes.map((i) => [`b/${i}/index.ts`, "x"] as const),
          ...list(650, (i) => `u/${i}.ts`).map((path) => [path, used] as const),
        ]),
        tree: [],
      };
    },
  ],
  [
    "imports from a deep folder",
    () => ({
      files: new Map([
        [
          `${"src/".repeat(49)}a.ts`,
          list(
            15_000,
            (i) => `from "@/${i}"; from "./${i}"; from "${i}/x";`,
          ).join("\n"),
        ],
      ]),
      tree: [],
    }),
  ],
];

function fastest(run: () => unknown): number {
  const times = Array.from({ length: 3 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  return Math.min(...times);
}

describe("the time a repository takes to read", () => {
  // Eight times the text is eight times the work; a square would be 64.
  it.each(GROWING)("reads %s in linear time", (_, read, make) => {
    const [small, large] = [make(64 * KB), make(512 * KB)];
    const time = fastest(() => read(small));
    expect(fastest(() => read(large))).toBeLessThan(Math.max(1_500, 16 * time));
  });

  it.each(SMALL)("reads %s quickly", (_, read, make) => {
    const text = make(256 * KB);
    expect(fastest(() => read(text))).toBeLessThan(500);
  });

  it.each(ACROSS)("links %s in a moment", (_, make) => {
    const { files, tree } = make();
    const types = new Map<string, RepositoryPathType>();
    for (const path of [...files.keys(), ...tree]) {
      for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1))
        types.set(path.slice(0, at), "tree");
      types.set(path, "blob");
    }
    // A resolver of its own each time: it remembers what it has looked up.
    const run = () => linkFiles(files, createReferenceResolver(types));
    expect(fastest(run)).toBeLessThan(1_500);
  });

  it("reads the statements around an unfinished one", () => {
    const resolve = createReferenceResolver(
      new Map<string, RepositoryPathType>(
        ["a/x.py", "a/b.py", "a/c.py", "a/d.py"].map((path) => [path, "blob"]),
      ),
    );
    const text =
      "from .b import (\n  one,\n  two\n)\nfrom .c import (\nfrom .d import three\n";
    expect(resolve("a/x.py", text)).toEqual(["a/b.py", "a/c.py", "a/d.py"]);
  });

  it("keeps what is too far from its opening to be one comment", () => {
    const far = `/*\n${"a\n".repeat(5_000)}*/`;
    expect(condenseSource(`${far}\n/* near\n*/\ncode();`, "a.js")).toBe(
      `${far}\ncode();`,
    );
    expect(condenseSource("<svg><SVG>a</Svg>b</svg>", "a.html")).toBe("b");
  });
});
