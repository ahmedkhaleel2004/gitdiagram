import DOMPurify from "dompurify";
import type { Mermaid } from "mermaid";

import { withDomNodesSerializingSafely } from "~/components/mermaid-diagram-helpers";
import {
  BUNDLED_LAYOUT,
  bundledLength,
  type CarvedLayout,
} from "./carved-layout";
import { extractLayout } from "./extract-layout";
import { withGitHubLinksOnly } from "./layout-check";
import {
  buildMermaidConfig,
  MERMAID_SVG_SANITIZE_OPTIONS,
} from "./mermaid-config";
import {
  enforceSafeMermaidLinks,
  sanitizeMermaidSourceForRender,
} from "./mermaid-security";

/*
 * Lays a diagram out for the carved viewer: Mermaid and ELK place its parts,
 * and the layout is read off their sanitized drawing (extract-layout.ts).
 * The one way the site lays a diagram out, in a visitor's browser (the
 * repository page, when it has no layout to draw) and in headless Chromium
 * on the server (public/diagram-layout/engine.html, whose layouts are kept
 * next to public diagrams: src/server/diagram-layout/), so both give the
 * same layout.
 *
 * Mermaid sizes each part by measuring its text. In the device's own fonts
 * a layout would differ from device to device, so the text is measured in
 * a font the site ships (LAYOUT_FONT, Archivo). Nobody sees that font: the
 * carving draws its own type. The drawing is laid out at its natural size
 * (a fixed, very wide stage), so the width of the page never changes it.
 *
 * Changing this file, or anything it lays out with, changes the layout
 * version (scripts/diagram-layout-version.mjs).
 */

const LAYOUT_FONT = "GitDiagram Layout";
const LAYOUT_FONT_URL = "/diagram-layout/archivo-v1.woff2";
// Glyphs the font lacks (non-Latin names) fall back to the device's own.
const LAYOUT_FONT_STACK = `"${LAYOUT_FONT}", sans-serif`;
// Wider than any diagram: Mermaid's drawing is never scaled to fit it.
const STAGE_WIDTH = 32768;

let mermaidLoad: Promise<Mermaid> | null = null;

/**
 * Mermaid, loaded on first use. Set up as soon as it arrives: left at its
 * defaults, Mermaid reads every `.mermaid` element on the page's load event
 * as diagram text, the viewer's own drawing included.
 */
export function loadMermaid(): Promise<Mermaid> {
  mermaidLoad ??= import("mermaid").then(
    ({ default: mermaid }) => {
      mermaid.initialize(buildMermaidConfig({ isDark: false }));
      return mermaid;
    },
    (error: unknown) => {
      mermaidLoad = null;
      throw error;
    },
  );
  return mermaidLoad;
}

let fontLoad: Promise<boolean> | null = null;

/**
 * Loads the font layouts are measured in. False (and the reason logged) if
 * it could not be had: the layout is then measured in the device's fonts.
 */
export function loadLayoutFont(): Promise<boolean> {
  fontLoad ??= (async () => {
    try {
      const face = new FontFace(
        LAYOUT_FONT,
        `url(${LAYOUT_FONT_URL}) format("woff2")`,
      );
      document.fonts.add(face);
      await face.load();
      return true;
    } catch (error) {
      console.warn(
        "[gitdiagram] The diagram layout font did not load; laying out in this device's fonts.",
        error,
      );
      fontLoad = null;
      return false;
    }
  })();
  return fontLoad;
}

/** Where Mermaid draws, out of sight, at the drawing's natural size. */
function createStage(): HTMLDivElement {
  const stage = document.createElement("div");
  stage.setAttribute("aria-hidden", "true");
  // Fixed, so its width never widens the page. Nothing the page sets on
  // its text (spacing, features) reaches the drawing: the server's page
  // (public/diagram-layout/engine.html) has none of the site's styles.
  stage.style.cssText =
    "all:initial;position:fixed;left:0;top:0;height:0;overflow:hidden;" +
    `width:${STAGE_WIDTH}px;visibility:hidden;pointer-events:none;z-index:-1`;
  document.body.append(stage);
  return stage;
}

/** Reads the carved layout off Mermaid's drawing, sanitized first. */
function readLayout(
  stage: HTMLElement,
  markup: string,
  source: string,
): CarvedLayout {
  const holder = document.createElement("div");
  stage.append(holder);
  try {
    holder.innerHTML = DOMPurify.sanitize(markup, MERMAID_SVG_SANITIZE_OPTIONS);
    enforceSafeMermaidLinks(holder);
    const svg = holder.querySelector("svg");
    if (!(svg instanceof SVGSVGElement))
      throw new Error("Mermaid returned no SVG.");
    let layout: CarvedLayout;
    try {
      layout = extractLayout(svg, { source });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Couldn't read the diagram's layout: ${reason}`);
    }
    if (!layout.nodes.length)
      throw new Error("Couldn't read the diagram's layout: it has no parts.");
    // Only GitHub links survive, as keys.
    return withGitHubLinksOnly(layout);
  } finally {
    holder.remove();
  }
}

export interface ComputedLayout {
  layout: CarvedLayout;
  /** Measured in the site's layout font (false: in the device's fonts). */
  inLayoutFont: boolean;
}

/**
 * Lays `chart` (GitDiagram's Mermaid source) out for the carved viewer.
 * `requireFont` fails instead of measuring in the device's fonts (the
 * server's layouts must be the same everywhere). `cancelled` is asked
 * between the two renders a bundled diagram takes.
 */
export async function computeCarvedLayout(
  chart: string,
  {
    requireFont = false,
    cancelled = () => false,
  }: { requireFont?: boolean; cancelled?: () => boolean } = {},
): Promise<ComputedLayout | null> {
  const [mermaid, inLayoutFont] = await Promise.all([
    loadMermaid(),
    loadLayoutFont(),
  ]);
  if (!inLayoutFont && requireFont)
    throw new Error("The diagram layout font did not load.");
  if (cancelled()) return null;
  const source = sanitizeMermaidSourceForRender(chart);
  const fontFamily = inLayoutFont ? LAYOUT_FONT_STACK : undefined;
  const stage = createStage();
  try {
    const render = async (mergeEdges: boolean) => {
      mermaid.initialize(
        buildMermaidConfig({ isDark: false, mergeEdges, fontFamily }),
      );
      const id = `gitdiagram-${Math.random().toString(36).slice(2)}`;
      const { svg } = await withDomNodesSerializingSafely(() =>
        mermaid.render(id, source, stage),
      );
      return readLayout(stage, svg, source);
    };
    let layout = await render(false);
    // A part with many connections draws as a bundle of long parallel
    // lines: lay it out again with them sharing trunks.
    if (bundledLength(layout) > BUNDLED_LAYOUT) {
      if (cancelled()) return null;
      layout = await render(true);
    }
    return { layout, inLayoutFont };
  } finally {
    stage.remove();
  }
}
