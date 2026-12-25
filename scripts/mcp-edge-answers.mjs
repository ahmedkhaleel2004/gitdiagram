#!/usr/bin/env node
// Writes .open-next/mcp-answers.json: what this build's MCP server answers to
// handshakes, pings, notifications and lists, for the edge Worker
// (src/lib/mcp-edge.ts). Part of scripts/cf-build.sh; needs the build's
// NEXT_PUBLIC_VIDEO_EXPLAINER, which decides the list of tools.
//
//   node scripts/mcp-edge-answers.mjs [file]
//
// The server runs under Node, not Bun: Bun's `Response.json` names a charset
// that Node's and the Worker's do not.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const file = process.argv[2] ?? ".open-next/mcp-answers.json";
const scratch = mkdtempSync(join(tmpdir(), "mcp-answers-"));
try {
  const outfile = join(scratch, "record.cjs");
  await build({
    entryPoints: ["src/server/mcp/record-edge-answers.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    conditions: ["react-server"],
    logLevel: "error",
  });
  const { default: bundle } = await import(pathToFileURL(outfile).href);
  const recorded = await bundle.recordEdgeAnswers();
  writeFileSync(file, JSON.stringify(recorded));
  console.log(
    `Wrote ${file} (${Object.keys(recorded.index).length} requests, ${recorded.answers.length} answers).`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
