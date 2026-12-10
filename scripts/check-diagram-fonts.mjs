// Checks, after `next build`, that the fonts the server measures diagram
// text in (public/diagram-layout/site-fonts/, src/features/diagram/
// text-widths.ts) are the very fonts the site serves (next/font, from
// src/app/layout.tsx). next/font fetches them from Google at build time: if
// Google changes one, the stored widths would no longer match the page.
// Then copy the new files into site-fonts/ (and diagram-layout-version.mjs)
// and their @font-face rules into public/diagram-layout/engine.html: that is a new layout version, so run
// `bun run layouts:backfill` after the deploy.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const chunks = join(root, ".next/static/chunks");
const media = join(root, ".next/static/media");
const ours = join(root, "public/diagram-layout/site-fonts");

const sha = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
// A rule without where its file is, its whitespace, quotes and semicolons.
const plain = (rule) =>
  rule
    .replace(/url\([^)]*\)/g, "")
    .replace(/["'\s;]/g, "")
    .toLowerCase();

const css = readdirSync(chunks)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(join(chunks, name), "utf8"))
  .join("\n");
const siteRules = [
  ...new Set(
    [...css.matchAll(/@font-face\s*\{[^}]*\}/g)]
      .map(([rule]) => rule)
      .filter((rule) =>
        /font-family:\s*["']?(Archivo|Martian Mono)["']?\s*;/.test(rule),
      ),
  ),
];
if (!siteRules.length) {
  console.error("No Archivo or Martian Mono @font-face in the build's CSS.");
  process.exit(1);
}
// Its @font-face rules are in the engine page itself.
const ourCss = readFileSync(
  join(root, "public/diagram-layout/engine.html"),
  "utf8",
);
const ourRules = new Set(
  [...ourCss.matchAll(/@font-face\s*\{[^}]*\}/g)].map(([rule]) => plain(rule)),
);
const ourFiles = new Set(
  readdirSync(ours)
    .filter((name) => name.endsWith(".woff2"))
    .map((name) => sha(join(ours, name))),
);
const problems = [];
for (const rule of siteRules) {
  const file = /url\([^)]*\/media\/([^)"']+)/.exec(rule)?.[1];
  if (!file) continue;
  if (!ourFiles.has(sha(join(media, file))))
    problems.push(`the site serves a font file site-fonts/ lacks: ${file}`);
  if (!ourRules.has(plain(rule)))
    problems.push(`engine.html lacks this @font-face: ${rule.slice(0, 160)}…`);
}
if (problems.length) {
  console.error(
    "The diagram layout's fonts differ from the site's (see this script's header):",
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `Diagram layout fonts match the site's (${siteRules.length} @font-face rules).`,
);
