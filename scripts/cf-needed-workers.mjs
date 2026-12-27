#!/usr/bin/env node
// The Workers a deploy counts on but does not create: whoever owns the
// Durable Object classes its configs bind from another script (`script_name`)
// and is not one of those configs itself. The deploy asks this first, before
// anything is built or uploaded, and stops with the missing one's name.
//
//   node scripts/cf-needed-workers.mjs check <config>...
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonc } from "./cf-page-cache-kv.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * @param {string[]} texts the wrangler configs one deploy uploads
 * @returns {string[]}
 */
export function workersNeeded(texts) {
  const configs = texts.map(parseJsonc);
  const own = new Set(configs.map((config) => config.name));
  const needed = configs.flatMap((config) =>
    (config.durable_objects?.bindings ?? []).flatMap((binding) =>
      binding.script_name && !own.has(binding.script_name)
        ? [binding.script_name]
        : [],
    ),
  );
  return [...new Set(needed)];
}

const [action, ...files] = process.argv.slice(2);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (action !== "check" || !files.length) {
    console.error(
      "usage: node scripts/cf-needed-workers.mjs check <config>...",
    );
    process.exit(2);
  }
  let missing = false;
  for (const name of workersNeeded(
    files.map((file) => readFileSync(join(root, file), "utf8")),
  )) {
    const asked = spawnSync(
      "bunx",
      ["wrangler", "deployments", "status", "--name", name],
      { cwd: root, encoding: "utf8" },
    );
    if (asked.status === 0) continue;
    missing = true;
    console.error(
      `The Worker "${name}" is needed by this deploy and could not be found. Nothing was built or deployed. If it was never deployed, do that first (workers/${name.replace(/^gitdiagram-(?:preview-|staging-)?/, "")}/README.md).\n${`${asked.stdout ?? ""}${asked.stderr ?? asked.error ?? ""}`.trim().slice(-600)}`,
    );
  }
  if (missing) process.exit(1);
}
