#!/usr/bin/env node
// The page cache's Workers KV namespace (PAGE_CACHE_KV) is bound by all four
// production Workers, so its id sits in four wrangler configs. This is the
// one place to set it, and the check the deploy runs before uploading
// anything: a config still holding a placeholder id would bind nothing real.
//
//   node scripts/cf-page-cache-kv.mjs set <namespace id>    all four configs
//   node scripts/cf-page-cache-kv.mjs check <config>...     exit 1 on a placeholder
//   node scripts/cf-page-cache-kv.mjs show                  the id each config holds
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export const PRODUCTION_CONFIGS = [
  "wrangler.edge.jsonc",
  "wrangler.jsonc",
  "wrangler.server.jsonc",
  "wrangler.server-local.jsonc",
];

// A KV namespace id is 32 hex characters.
const NAMESPACE_ID = /^[0-9a-f]{32}$/;

/**
 * wrangler config text as an object: comments and trailing commas removed.
 * @param {string} text
 * @returns {{
 *   name?: string;
 *   kv_namespaces?: Array<{ binding?: string; id?: string }>;
 *   durable_objects?: { bindings?: Array<{ script_name?: string }> };
 * }}
 */
export function parseJsonc(text) {
  const stripped = text.replace(
    /("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (/** @type {string} */ _, /** @type {string | undefined} */ string) =>
      string ?? "",
  );
  return JSON.parse(stripped.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * What is wrong with a config's KV bindings, one line each (none: []).
 * @param {string} text
 * @param {string} file
 * @returns {string[]}
 */
export function kvProblems(text, file) {
  let config;
  try {
    config = parseJsonc(text);
  } catch (error) {
    return [
      `${file}: not readable (${error instanceof Error ? error.message : "unknown"})`,
    ];
  }
  const problems = [];
  for (const namespace of config.kv_namespaces ?? []) {
    const id = String(namespace?.id ?? "");
    if (!NAMESPACE_ID.test(id))
      problems.push(
        `${file}: ${namespace?.binding ?? "a KV binding"} has id "${id}", not a real namespace id`,
      );
  }
  return problems;
}

/**
 * The config text with PAGE_CACHE_KV's id replaced, or null without one.
 * @param {string} text
 * @param {string} id
 * @returns {string | null}
 */
export function withPageCacheKvId(text, id) {
  const binding =
    /("binding"\s*:\s*"PAGE_CACHE_KV"\s*,\s*"id"\s*:\s*")[^"]*(")/;
  if (!binding.test(text)) return null;
  return text.replace(binding, `$1${id}$2`);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "set") {
    const id = rest[0] ?? "";
    if (!NAMESPACE_ID.test(id)) {
      console.error(`"${id}" is not a KV namespace id (32 hex characters).`);
      process.exit(1);
    }
    for (const file of PRODUCTION_CONFIGS) {
      const path = join(root, file);
      const next = withPageCacheKvId(readFileSync(path, "utf8"), id);
      if (next === null) {
        console.error(`${file}: no PAGE_CACHE_KV binding to set.`);
        process.exit(1);
      }
      writeFileSync(path, next);
      console.log(`${file}: PAGE_CACHE_KV = ${id}`);
    }
    return;
  }
  if (command === "check") {
    const files = rest.filter(Boolean);
    const problems = files.flatMap((file) =>
      kvProblems(readFileSync(join(root, file), "utf8"), file),
    );
    if (problems.length) {
      for (const problem of problems) console.error(problem);
      console.error(
        "Nothing was deployed. Set the id with: node scripts/cf-page-cache-kv.mjs set <id>",
      );
      process.exit(1);
    }
    return;
  }
  if (command === "show") {
    for (const file of PRODUCTION_CONFIGS) {
      const config = parseJsonc(readFileSync(join(root, file), "utf8"));
      const namespace = (config.kv_namespaces ?? []).find(
        (entry) => entry.binding === "PAGE_CACHE_KV",
      );
      console.log(`${file}: ${namespace?.id ?? "(none)"}`);
    }
    return;
  }
  console.error(
    "Usage: cf-page-cache-kv.mjs set <id> | check <config>... | show",
  );
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main();
