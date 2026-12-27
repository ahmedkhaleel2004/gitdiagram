// The parts of Mermaid the diagram viewer fetches ahead, by the names it
// uses. A Mermaid upgrade renames them and they are only written there, so
// next.config.js reads them here to leave them out of the Workers build.
import { readFileSync } from "node:fs";

/**
 * @param {URL} root the repository's folder
 * @returns {string[]}
 */
export function mermaidParts(root) {
  const viewer = readFileSync(
    new URL("src/components/generation/load-diagram-renderer.ts", root),
    "utf8",
  );
  return Array.from(
    viewer.matchAll(/import\("(mermaid\/[^"]+)"\)/g),
    (match) => match[1] ?? "",
  );
}
