// The version of the code that weighs a diagram's carvings for the repository
// page's first drawing (src/features/diagram/first-drawing.ts): a hash of
// every file that decides them, which is that file's whole import graph
// (carving-version.test.ts keeps the list complete). The carvings are stored
// with the diagram's layout and read for exactly one version, so any change
// here has each page work them out once more, the next time it renders.
// next.config.js gives it to the site as DIAGRAM_CARVING_VERSION.
//
// Apart from the layout version (diagram-layout-version.mjs) on purpose: a
// change to a carving must never lay every diagram out again.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const DIAGRAM_CARVING_FILES = [
  "src/components/e6/carved-geometry.ts",
  "src/components/e6/group-names.ts",
  "src/components/mermaid-diagram-carving.ts",
  "src/components/mermaid-diagram-layout.ts",
  "src/features/diagram/carved-layout.ts",
  "src/features/diagram/first-drawing.ts",
  "src/features/diagram/layout-check.ts",
  "src/features/diagram/mermaid-security.ts",
  "src/features/diagram/text-widths.ts",
];

/**
 * The carving version for the checkout at `root` (a file: URL).
 * @param {URL} root
 */
export function diagramCarvingVersion(root) {
  const hash = createHash("sha256");
  for (const file of DIAGRAM_CARVING_FILES)
    hash.update(readFileSync(new URL(file, root)));
  return hash.digest("hex").slice(0, 16);
}
