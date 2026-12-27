#!/usr/bin/env node
// Leaves no character over Latin-1 in the server's script. One is enough for
// V8 to keep the whole of it at two bytes a character: 28 million characters
// took 55 MB of an isolate's 128, with nothing running. The bundler writes them
// as escapes everywhere but in regular expressions, where an escape means the
// same. Run by scripts/cf-build.sh.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @param {string} script
 * @returns {string}
 */
export function plainScript(script) {
  return script.replace(
    /[^\u0000-\u00ff]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function main() {
  const folder = ".open-next";
  let characters = 0;
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.m?js$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    // The browser's own files are served as they were built.
    if (path.startsWith(join(folder, "assets"))) continue;
    const script = readFileSync(path, "utf8");
    const found = script.match(/[^\u0000-\u00ff]/g)?.length ?? 0;
    if (!found) continue;
    // Only the one bundle: a file in node_modules may hold such text in a
    // template whose raw form matters.
    if (!/^(?:handler|index)\.mjs$/.test(entry.name)) continue;
    writeFileSync(path, plainScript(script));
    characters += found;
    console.log(`${path}: ${found} characters escaped`);
  }
  if (!characters) console.log("The server's script was plain already.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main();
