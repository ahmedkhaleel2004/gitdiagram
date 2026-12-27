// Checks that this checkout's Mermaid carries GitDiagram's patch
// (patches/mermaid@….patch): the drawing code reads one kept copy of the
// configuration instead of copying all of it hundreds of times a diagram.
// bun leaves a patch out without a word once Mermaid's version no longer
// matches its name, so the build stops here instead.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CHUNKS = "node_modules/mermaid/dist/chunks/mermaid.core";

/**
 * The patched file, as an import path; throws without the patch.
 * @param {string} root
 */
export function requireMermaidPatch(root) {
  const chunk = readdirSync(join(root, CHUNKS)).find(
    (name) =>
      name.endsWith(".mjs") &&
      readFileSync(join(root, CHUNKS, name), "utf8").includes(
        "keptConfig = getConfig();",
      ),
  );
  if (!chunk) {
    const { version } = JSON.parse(
      readFileSync(join(root, "node_modules/mermaid/package.json"), "utf8"),
    );
    throw new Error(
      `Mermaid ${version} is installed without GitDiagram's patch, so diagrams would lay out slower. Make it again for this version: \`bun patch mermaid\`, the change in patches/mermaid@*.patch, \`bun patch --commit node_modules/mermaid\` (and name the new version in package.json).`,
    );
  }
  return { chunk: `mermaid/dist/chunks/mermaid.core/${chunk}` };
}
