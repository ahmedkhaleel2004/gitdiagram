#!/usr/bin/env node
// Refreshes the home page's example layouts (src/features/home/layouts/)
// from the layouts gitdiagram.com stores for those diagrams: the same
// layout each repository page draws, made by this checkout's layout
// version. Run it after a diagram is regenerated or after a deploy that
// changes the layout version (once `bun run layouts:backfill --apply` has
// laid the examples out again).
//
//   node scripts/home-layouts.mjs            write the four files
//   node scripts/home-layouts.mjs --check    exit 1 when any is stale
//
// ORIGIN picks another site (a branch preview reads the same storage).

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { format, resolveConfig } from "prettier";

import { diagramLayoutVersion } from "./diagram-layout-version.mjs";

const root = new URL("../", import.meta.url);
const origin = process.env.ORIGIN ?? "https://gitdiagram.com";
const check = process.argv.includes("--check");

/** The examples (src/features/home/examples.ts) and their files. */
const EXAMPLES = [
  ["fastapi", "fastapi", "fastapi"],
  ["pallets", "flask", "flask"],
  ["monkeytypegame", "monkeytype", "monkeytype"],
  ["ahmedkhaleel2004", "gitdiagram", "gitdiagram"],
];

const version = diagramLayoutVersion(root);
let stale = 0;
for (const [owner, repo, file] of EXAMPLES) {
  const url = new URL("/api/diagram-preview", origin);
  url.search = new URLSearchParams({
    username: owner,
    repo,
    layout: version,
  }).toString();
  const response = await fetch(url, { redirect: "manual" });
  if (!response.ok)
    throw new Error(`${owner}/${repo}: ${response.status} from ${url}`);
  const body = await response.json();
  if (!body.layout)
    throw new Error(
      `${owner}/${repo}: no stored layout for version ${version} (${body.layoutMiss ?? "no reason given"})`,
    );
  const path = new URL(`src/features/home/layouts/${file}.json`, root);
  const filepath = fileURLToPath(path);
  const next = await format(JSON.stringify(body.layout), {
    ...(await resolveConfig(filepath)),
    filepath,
  });
  const same = readFileSync(path, "utf8") === next;
  if (!same) stale++;
  if (!check && !same) writeFileSync(path, next);
  console.log(
    `${owner}/${repo}: ${same ? "current" : check ? "stale" : "refreshed"}`,
  );
}
if (check && stale) process.exit(1);
