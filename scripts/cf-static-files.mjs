#!/usr/bin/env node
// Writes a build's hashed files (_next/static) to the page cache's Workers KV
// namespace, before the Workers that serve them go live: while a deploy
// spreads, a machine still on the old version answers for the new files from
// there (src/lib/static-files.ts). scripts/cf-deploy.sh runs it.
//
//   node scripts/cf-static-files.mjs <wrangler config> <folder of _next/static>
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import {
  STATIC_FILES_PATH,
  STATIC_FILES_TTL_SECONDS,
  staticFileKey,
  staticFileType,
} from "../src/lib/static-files.ts";

const [config, folder] = process.argv.slice(2);
if (!config || !folder) {
  console.error("usage: node scripts/cf-static-files.mjs <config> <folder>");
  process.exit(2);
}
const entries = readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => {
    const file = join(entry.parentPath, entry.name);
    const path = relative(folder, file).split(sep).join("/");
    return {
      key: staticFileKey(`${STATIC_FILES_PATH}${path}`),
      value: readFileSync(file).toString("base64"),
      base64: true,
      expiration_ttl: STATIC_FILES_TTL_SECONDS,
      metadata: { type: staticFileType(path) },
    };
  });
if (!entries.length) {
  console.error(`No files under ${folder}.`);
  process.exit(1);
}

const temporary = mkdtempSync(join(tmpdir(), "static-files-"));
const list = join(temporary, "files.json");
writeFileSync(list, JSON.stringify(entries));
const put = spawnSync(
  "bunx",
  // prettier-ignore
  ["wrangler", "kv", "bulk", "put", list, "-c", config, "--binding", "PAGE_CACHE_KV", "--remote"],
  { stdio: "inherit" },
);
rmSync(temporary, { recursive: true, force: true });
if (put.status !== 0) {
  console.error("The new build's files did not reach Workers KV.");
  process.exit(1);
}
console.log(`Wrote ${entries.length} files to Workers KV.`);
