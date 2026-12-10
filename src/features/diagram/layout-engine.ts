import { computeCarvedLayout } from "./compute-layout";

/*
 * The page the server lays public diagrams out in
 * (public/diagram-layout/engine.html, built by
 * scripts/build-diagram-layout-engine.mjs): headless Chromium on a render
 * container opens it and calls `gitdiagramLayoutEngine.layout(chart)`
 * (src/server/diagram-layout/compute.ts). The same code a visitor's browser
 * lays diagrams out with, in the font the site ships, required here.
 */

const version = process.env.NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION ?? "";

(
  window as Window & {
    gitdiagramLayoutEngine?: {
      version: string;
      layout(chart: string): Promise<{ version: string; layout: unknown }>;
    };
  }
).gitdiagramLayoutEngine = {
  version,
  async layout(chart: string) {
    const computed = await computeCarvedLayout(chart, { requireFont: true });
    if (!computed) throw new Error("The layout was cancelled.");
    return { version, layout: computed.layout };
  },
};
