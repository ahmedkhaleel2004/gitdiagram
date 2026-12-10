// The version of the code that lays diagrams out: a hash of every file that
// decides where Mermaid and ELK put a diagram's parts, of the font they
// measure its text in, and of Mermaid's, ELK's and DOMPurify's versions (the
// layout is read off the sanitized drawing). A layout is kept for exactly one
// version, in the browser (src/features/diagram/layout-cache.ts) and in
// storage (src/server/diagram-layout/), so any change here lays every
// diagram out afresh. next.config.js gives it to the site
// (NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION) and scripts/build-diagram-layout-engine.mjs
// to the page that lays diagrams out on the server.
//
// Only what changes a layout belongs here: the carving drawn from a layout
// runs afresh on every draw, so a change there needs no new version. The
// text widths stored with a layout (src/features/diagram/text-widths.ts)
// are part of it: the fonts and code they are measured with, and the
// carved diagram's styles that size its text (TEXT_STYLE_FILE, only its
// declarations that can change a text's width: a colour is no new version).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// scripts/container-image-files.mjs puts every one of these in the render
// containers' image tag, so a new version always reaches the containers.
export const DIAGRAM_LAYOUT_FILES = [
  "node_modules/mermaid/package.json",
  "node_modules/elkjs/package.json",
  "node_modules/dompurify/package.json",
  "public/diagram-layout/archivo-v1.woff2",
  "src/features/diagram/compute-layout.ts",
  "src/features/diagram/carved-layout.ts",
  "src/features/diagram/elk-in-worker.ts",
  "src/features/diagram/extract-layout.ts",
  "src/features/diagram/mermaid-config.ts",
  "src/features/diagram/mermaid-security.ts",
  "src/features/diagram/layout-engine.ts",
  "src/features/diagram/text-widths.ts",
  "src/components/e6/text-measure.ts",
  "public/diagram-layout/engine.html",
  "public/diagram-layout/site-fonts/archivo-068feab4.woff2",
  "public/diagram-layout/site-fonts/archivo-2e482247.woff2",
  "public/diagram-layout/site-fonts/archivo-db545dba.woff2",
  "public/diagram-layout/site-fonts/martian-6fb15219.woff2",
  "public/diagram-layout/site-fonts/martian-990e07bd.woff2",
  "public/diagram-layout/site-fonts/martian-a435f20e.woff2",
  "public/diagram-layout/site-fonts/martian-b66a7498.woff2",
];

const TEXT_STYLE_FILE = "src/components/e6/carved-diagram.module.css";
// Declarations that can change how wide a text measures.
const TEXT_PROPERTY =
  /^\s*(font[\w-]*|letter-spacing|word-spacing|text-transform|white-space|--t|--carve-text)\s*:/;

/**
 * The carved diagram's rules, cut down to their selectors and the
 * declarations that size text.
 * @param {string} css
 */
function textStyles(css) {
  const kept = [];
  const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selector = "", body = ""] of uncommented.matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  )) {
    const declarations = body
      .split(";")
      .filter((declaration) => TEXT_PROPERTY.test(declaration))
      .map((declaration) => declaration.trim().replace(/\s+/g, " "));
    if (declarations.length)
      kept.push(
        `${selector.trim().replace(/\s+/g, " ")}{${declarations.join(";")}}`,
      );
  }
  return kept.join("\n");
}

/**
 * The layout version for the checkout at `root` (a file: URL).
 * @param {URL} root
 */
export function diagramLayoutVersion(root) {
  const hash = createHash("sha256");
  for (const file of DIAGRAM_LAYOUT_FILES)
    hash.update(readFileSync(new URL(file, root)));
  hash.update(textStyles(readFileSync(new URL(TEXT_STYLE_FILE, root), "utf8")));
  return hash.digest("hex").slice(0, 16);
}
