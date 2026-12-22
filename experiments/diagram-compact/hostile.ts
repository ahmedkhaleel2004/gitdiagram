// Files made to be slow: none may take more than a moment to read.
import { condenseReadme } from "~/server/generate/repository-context";
import { condenseSource } from "~/server/generate/source-excerpt";
import { createReferenceResolver } from "~/server/generate/source-references";
import { findUsedNames } from "~/server/generate/source-symbols";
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
for (const [name, text] of Object.entries({
  c: big("int name_a(int b, "),
  c2: big("int a *\n"),
  words: big("abc_def "),
  long: big("a"),
  html: big("func aaaa<"),
}))
  for (const file of ["a.c", "a.ts"])
    time(`names ${name} ${file}`, () =>
      findUsedNames(
        new Map([
          [file, text],
          ["b.ts", text],
        ]),
        {},
      ),
    );
for (const piece of ['"""a"b\n', "/* a\n", "# a\n", "// a\n", "'''"])
  for (const file of ["a.py", "a.c"])
    time(`condense ${JSON.stringify(piece)} ${file}`, () =>
      condenseSource(big(piece), file),
    );
for (const piece of ["<!-- ", "[a](", "![", "<a ", "[a", "- - "])
  time(`readme ${JSON.stringify(piece)}`, () =>
    condenseReadme(big(piece, 30_000)),
  );
