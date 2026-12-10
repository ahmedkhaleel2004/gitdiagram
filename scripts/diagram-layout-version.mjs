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
// runs afresh on every draw, so a change there needs no new version.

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
];

/**
 * The layout version for the checkout at `root` (a file: URL).
 * @param {URL} root
 */
export function diagramLayoutVersion(root) {
  const hash = createHash("sha256");
  for (const file of DIAGRAM_LAYOUT_FILES)
    hash.update(readFileSync(new URL(file, root)));
  return hash.digest("hex").slice(0, 16);
}
