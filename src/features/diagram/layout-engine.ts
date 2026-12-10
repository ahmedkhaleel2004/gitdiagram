import styles from "~/components/e6/carved-diagram.module.css";
import { createTextMeasure } from "~/components/e6/text-measure";
import { VIEWER_TEXT } from "~/components/mermaid-diagram-carving";
import { computeCarvedLayout } from "./compute-layout";
import { MEASURE_KINDS, textsToMeasure } from "./text-widths";

/*
 * The page the server lays public diagrams out in
 * (public/diagram-layout/engine.html, built by
 * scripts/build-diagram-layout-engine.mjs): headless Chromium on a render
 * container opens it and calls `gitdiagramLayoutEngine.layout(chart)`
 * (src/server/diagram-layout/compute.ts). The same code a visitor's browser
 * lays diagrams out with, in the font the site ships, required here.
 *
 * It then measures the layout's text as the repository page draws it: in
 * the site's own fonts (public/diagram-layout/site-fonts/) and the carved
 * diagram's own styles, with the measuring code the site uses
 * (text-measure.ts). Those widths are stored with the layout
 * (text-widths.ts).
 */

const version = process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "";
const SITE_FONTS = ["Archivo", "Martian Mono"];

async function measureText(layout: Parameters<typeof textsToMeasure>[0]) {
  const texts = textsToMeasure(layout);
  // Every part of the fonts this text needs, loaded before measuring.
  const sample = [
    ...new Set(MEASURE_KINDS.flatMap((kind) => texts[kind]).join("")),
  ].join("");
  const measure = await createTextMeasure(styles, VIEWER_TEXT, sample || " ");
  // Measured in another font, the widths would be wrong everywhere.
  for (const family of SITE_FONTS)
    if (
      ![...document.fonts].some(
        (face) =>
          face.family.replace(/"/g, "") === family && face.status === "loaded",
      )
    )
      throw new Error(`The site's font ${family} did not load.`);
  const widths = {} as Record<
    (typeof MEASURE_KINDS)[number],
    [string, number][]
  >;
  for (const kind of MEASURE_KINDS)
    widths[kind] = texts[kind].map((text) => [text, measure(text, kind)]);
  return { size: VIEWER_TEXT, widths };
}

(
  window as Window & {
    gitdiagramLayoutEngine?: {
      version: string;
      layout(
        chart: string,
      ): Promise<{ version: string; layout: unknown; text: unknown }>;
    };
  }
).gitdiagramLayoutEngine = {
  version,
  async layout(chart: string) {
    const computed = await computeCarvedLayout(chart, { requireFont: true });
    if (!computed) throw new Error("The layout was cancelled.");
    const text = await measureText(computed.layout);
    return { version, layout: computed.layout, text };
  },
};
