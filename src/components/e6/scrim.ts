"use client";

import { useTheme } from "next-themes";

/*
 * The dim behind a menu, sheet, dialog or lightbox, done so Safari on an
 * iPhone tints its status bar and toolbars to match instead of leaving
 * light bands. Safari reads a fixed layer's background-color at those
 * edges on the layer's first frame and keeps it; it skips a layer that is
 * nearly transparent then, or that blurs what is behind it. So:
 *
 *   <Overlay
 *     key={useScrimKey()}        // a theme flip draws a fresh layer
 *     data-e6-scrim="lightbox"   // menu | dialog | lightbox: the page's own
 *                                // colour takes the tint (globals.css)
 *     className="e6-scrim"       // colour + fade (globals.css)
 *   />
 *
 * `.e6-scrim` runs past every edge, holds the dim in its colour and fades
 * with filter: opacity() on [data-state] (Radix sets it). A blur, if any,
 * goes on a separate layer under it, never on the coloured one.
 */
export function useScrimKey(): string {
  const { resolvedTheme } = useTheme();
  return `scrim-${resolvedTheme ?? "light"}`;
}
