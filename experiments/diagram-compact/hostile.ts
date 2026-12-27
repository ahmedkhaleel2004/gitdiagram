// Files made to be slow: none may take more than a moment to read.
import {
  condenseReadme,
  digestReadme,
} from "~/server/generate/repository-context";
import { buildRepositoryMap } from "~/server/generate/repository-map";
import { condenseSource } from "~/server/generate/source-excerpt";
import { createReferenceResolver } from "~/server/generate/source-references";
const big = (text: string, size = 500_000) =>
  text.repeat(Math.ceil(size / text.length)).slice(0, size);
const resolve = createReferenceResolver(
  new Map([
    ["a.ts", "blob"],
    ["b.ts", "blob"],
  ]),
);
const time = (name: string, run: () => unknown) => {
  const t = performance.now();
  run();
  console.log(name.padEnd(28), `${(performance.now() - t).toFixed(0)} ms`);
};
for (const piece of [
  "import {a,",
  "import type a,",
  "export type {",
  "`/api/a",
  "#[cfg(test)] mod a {",
  "use a::{b,",
  "if TYPE_CHECKING:\n  \n",
  'require "a',
  "a".repeat(50),
])
  for (const file of ["a.ts", "a.py", "a.rs", "a.rb", "a.c", "a.go"]) {
    const text = big(`${piece} `);
    const t = performance.now();
    resolve(file, text);
    const ms = performance.now() - t;
    if (ms > 150)
      console.log("resolve", file, JSON.stringify(piece), ms.toFixed(0));
  }
// A whole repository of them: as much as is ever analyzed (6 MB).
for (const [name, text] of Object.entries({
  c: big("int name_a(int b, "),
  c2: big("int a *\n"),
  words: big("abc_def "),
  long: big("a"),
  html: big("func aaaa<"),
  calls: Array.from(
    { length: 40_000 },
    (_, i) => `function f${i}(){g${i}()}`,
  ).join("\n"),
  imports: big('import {aa, bb, cc} from "./file1";\n'),
  goUses: big("proxy.Name(a.Bc.De)"),
  goImports: `import (\n${big('  "example.com/x/src"\n')}`,
  python: big("from .file1 import aaa, bbb\n"),
  types: big("Aaa Bbb Ccc Ddd "),
}))
  for (const extension of ["c", "ts", "go", "py", "rs", "cs", "rb"]) {
    const texts = new Map(
      Array.from({ length: 12 }, (_, i) => [`src/file${i}.${extension}`, text]),
    );
    const pathTypes = new Map<string, "blob" | "tree">([
      ["src", "tree"],
      ...[...texts.keys()].map((path) => [path, "blob"] as const),
    ]);
    const t = performance.now();
    buildRepositoryMap({
      texts,
      pathTypes,
      sourcePaths: [...texts.keys()],
      size: () => text.length,
      nameRank: new Map(),
      resolve: createReferenceResolver(pathTypes),
      budget: 3_000,
    });
    const ms = performance.now() - t;
    if (ms > 1_000) console.log("map", name, extension, `${ms.toFixed(0)} ms`);
  }
// Many small files that all use each other, and very deep folders.
for (const [name, path] of Object.entries({
  flat: (i: number) => `src/file${i}.ts`,
  deep: (i: number) => `${"a/".repeat(i % 200)}file${i}.ts`,
})) {
  const text = Array.from({ length: 300 }, (_, i) => `f${i}();`).join("\n");
  const texts = new Map(
    Array.from({ length: 3_000 }, (_, i) => [
      path(i),
      `export function f${i}() {}\n${text}`,
    ]),
  );
  const pathTypes = new Map([...texts.keys()].map((p) => [p, "blob"] as const));
  time(`map ${name}`, () =>
    buildRepositoryMap({
      texts,
      pathTypes,
      sourcePaths: [...texts.keys()],
      size: () => 3_000,
      nameRank: new Map(),
      resolve: createReferenceResolver(pathTypes),
      budget: 3_000,
    }),
  );
}
for (const piece of ['"""a"b\n', "/* a\n", "# a\n", "// a\n", "'''"])
  for (const file of ["a.py", "a.c"])
    time(`condense ${JSON.stringify(piece)} ${file}`, () =>
      condenseSource(big(piece), file),
    );
for (const piece of [
  "<!-- ",
  "[a](",
  "![",
  "<a ",
  "[a",
  "- - ",
  "# a\n",
  "### ",
])
  time(`readme ${JSON.stringify(piece)}`, () => {
    condenseReadme(big(piece, 30_000));
    digestReadme(big(piece, 30_000), 600);
  });
