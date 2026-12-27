// Builds the page the server lays public diagrams out in
// (src/features/diagram/layout-engine.ts) into public/diagram-layout/engine/,
// where public/diagram-layout/engine.html loads it. Headless Chromium on a
// render container opens that page (src/server/diagram-layout/compute.ts).
// Runs before `next build`; the output is generated, not committed.
//
// It is the site's own layout code (src/features/diagram/compute-layout.ts)
// with the site's layout version, so its layouts are the ones a visitor's
// browser would work out. ELK runs on the page's thread here (the site runs
// the same ELK in a worker, next.config.js): the same layout either way.

import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { diagramLayoutVersion } from "./diagram-layout-version.mjs";
import { requireMermaidPatch } from "./mermaid-patch.mjs";

const rootUrl = new URL("..", import.meta.url);
const root = fileURLToPath(rootUrl);
const outdir = `${root}public/diagram-layout/engine`;

requireMermaidPatch(root);

rmSync(outdir, { recursive: true, force: true });

const version = diagramLayoutVersion(rootUrl);
const result = await build({
  absWorkingDir: root,
  entryPoints: { "layout-engine": "src/features/diagram/layout-engine.ts" },
  outdir,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  legalComments: "none",
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION": JSON.stringify(version),
  },
  metafile: true,
  logLevel: "warning",
});

const bytes = Object.values(result.metafile.outputs).reduce(
  (total, output) => total + output.bytes,
  0,
);
console.log(
  `Diagram layout engine ${version}: ${Object.keys(result.metafile.outputs).length} files, ${(bytes / 1e6).toFixed(2)} MB → public/diagram-layout/engine/`,
);
