// The version of the code that draws a diagram's README picture
// (/{owner}/{repo}/diagram.png): a hash of every file that decides how it
// looks, of the fonts it is drawn in and of Next.js (which brings Satori and
// resvg). A drawn picture is stored for exactly one version
// (src/server/og/stored-picture.ts), so any change here draws every picture
// afresh, once, the next time it is asked for. next.config.js gives it to
// the site as DIAGRAM_PICTURE_VERSION.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const DIAGRAM_PICTURE_FILES = [
  "node_modules/next/package.json",
  "public/og-fonts/Archivo-Regular.ttf",
  "public/og-fonts/Archivo-SemiBold.ttf",
  "public/og-fonts/Archivo-Display.ttf",
  "public/og-fonts/MartianMono-Regular.ttf",
  "src/components/e6/brand-mark-drawing.ts",
  "src/server/generate/graph.ts",
  "src/server/og/e6.tsx",
  "src/server/og/diagram-picture.tsx",
];

/**
 * The picture version for the checkout at `root` (a file: URL).
 * @param {URL} root
 */
export function diagramPictureVersion(root) {
  const hash = createHash("sha256");
  for (const file of DIAGRAM_PICTURE_FILES)
    hash.update(readFileSync(new URL(file, root)));
  return hash.digest("hex").slice(0, 16);
}
