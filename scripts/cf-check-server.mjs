#!/usr/bin/env node
// Keeps the server's script quick to start. Every new isolate parses the whole
// of it before it answers (about 1 request in 20 meets one), so the build
// fails, before anything is deployed, when one of these comes undone:
//
// - the server starts from a microtask (patches/@opennextjs%2Fcloudflare@*):
//   otherwise V8 parses the whole script twice. The patch is tied to one
//   OpenNext version; after an upgrade, make it again (`bun patch`).
// - what a Worker never runs stays out (NOT_ON_WORKERS in next.config.js).
//
// Run by scripts/cf-build.sh.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 14.2 MB on 2026-12-24, 22.4 MB before the browser's libraries were left out.
export const LARGEST_SERVER_MB = 17;

// Text found in each library a Worker never runs, and nowhere in the site.
const NOT_ON_WORKERS = {
  Mermaid: "katex",
  "ELK (Mermaid's layout engine)": "org.eclipse.elk",
  PostHog: "rrweb",
  Puppeteer: "chromium-bidi",
};

/**
 * @param {string} script the server's script, as OpenNext bundled it
 * @returns {string[]} what is wrong with it
 */
export function serverScriptFaults(script) {
  const faults = [];
  const megabytes = script.length / 1e6;
  if (megabytes > LARGEST_SERVER_MB)
    faults.push(
      `The server's script is ${megabytes.toFixed(1)} MB, over ${LARGEST_SERVER_MB}. Something large joined it: leave out what a Worker never runs (NOT_ON_WORKERS in next.config.js), or raise LARGEST_SERVER_MB if it belongs there.`,
    );
  for (const [library, text] of Object.entries(NOT_ON_WORKERS))
    if (script.includes(text))
      faults.push(
        `${library} is in the server's script ("${text}"). A Worker never runs it: its import must be listed in browserOnly (next.config.js).`,
      );
  if (!/=\s*await Promise\.resolve\(\)\.then\(/.test(script.slice(-20_000)))
    faults.push(
      "The server no longer starts from a microtask, so every new isolate parses its script twice. Is patches/@opennextjs%2Fcloudflare@*.patch still applied to the installed OpenNext?",
    );
  return faults;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = ".open-next/server-functions/default/handler.mjs";
  const script = readFileSync(file, "latin1");
  const faults = serverScriptFaults(script);
  for (const fault of faults) console.error(`${file}: ${fault}`);
  if (faults.length) process.exit(1);
  console.log(`The server's script: ${(script.length / 1e6).toFixed(1)} MB.`);
}
