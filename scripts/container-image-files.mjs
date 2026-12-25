// The files the render containers' image is made from and runs, whose hash
// names the image (scripts/cf-container-image.mjs): a change to any of them
// is a new image, so every container gets it at the next deploy.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { DIAGRAM_CARVING_FILES } from "./diagram-carving-version.mjs";
import { DIAGRAM_LAYOUT_FILES } from "./diagram-layout-version.mjs";

/**
 * Every file under `path` (relative to `root`), tests left out.
 * @param {string} root
 * @param {string} path
 * @returns {string[]}
 */
function filesUnder(root, path) {
  const full = join(root, path);
  if (!statSync(full, { throwIfNoEntry: false })) return [];
  if (statSync(full).isFile()) return [path];
  return readdirSync(full, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1));
}

/**
 * The source files the container routes run: their whole import graph.
 * @param {string} root
 */
async function routeSources(root) {
  const entryPoints = [
    ...filesUnder(root, "src/app/api/video").filter((file) =>
      file.endsWith("/route.ts"),
    ),
    "src/app/api/internal/diagram-layout/route.ts",
    "src/app/api/internal/browse-index/drain/route.ts",
    // The page Chromium lays diagrams out in (built into the image).
    "src/features/diagram/layout-engine.ts",
    "src/proxy.ts",
    "src/instrumentation.ts",
  ];
  const result = await build({
    absWorkingDir: root,
    entryPoints,
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    packages: "external",
    outdir: "out",
    logLevel: "silent",
    loader: { ".css": "empty", ".svg": "empty" },
  });
  return Object.keys(result.metafile.inputs).filter(
    (file) => !file.includes("node_modules"),
  );
}

/**
 * Every file that goes into the image, relative to `root` (a path), sorted
 * and once each.
 * @param {string} root
 */
export async function containerImageFiles(root) {
  const files = [
    ...(await routeSources(root)),
    // What Chromium loads to draw a film, and the sounds mixed into it.
    ...filesUnder(root, "public/video-engine"),
    // The layout engine's page and font (its code is built in the image).
    ...filesUnder(root, "public/diagram-layout").filter(
      (file) => !file.startsWith("public/diagram-layout/engine/"),
    ),
    // Every file the layout version hashes, whether the engine imports it
    // or not (the ELK worker is swapped in by next.config.js and the
    // packages' versions are not sources, so the import graph above misses
    // them): a new layout version is always a new image, or the containers
    // would answer every ask for it with 409.
    ...DIAGRAM_LAYOUT_FILES,
    // The same for the carving version: a container on an older one would
    // store carvings no page reads.
    ...DIAGRAM_CARVING_FILES,
    "scripts/diagram-carving-version.mjs",
    "scripts/diagram-layout-version.mjs",
    "scripts/build-diagram-layout-engine.mjs",
    "scripts/mermaid-patch.mjs",
    // What the image is built from and with.
    ...[
      "Dockerfile",
      ".dockerignore",
      "package.json",
      "bun.lock",
      "next.config.js",
      "tsconfig.json",
      "patches",
      "scripts/container-image-files.mjs",
    ].flatMap((path) => filesUnder(root, path)),
  ];
  return [...new Set(files)].sort();
}
