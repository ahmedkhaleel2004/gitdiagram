/**
 * The drawing of GitDiagram's mark (brand-mark.tsx), shared with the share
 * cards (src/server/og/e6.tsx). src/app/icon.svg is the same drawing.
 */

/** The block's outline, its corners rounded. The faces are clipped to it. */
export const MARK_OUTLINE =
  "M29.23 5.6Q32 4 34.77 5.6L53.48 16.4Q56.25 18 56.25 21.2L56.25 42.8Q56.25 46 53.48 47.6L34.77 58.4Q32 60 29.23 58.4L10.52 47.6Q7.75 46 7.75 42.8L7.75 21.2Q7.75 18 10.52 16.4Z";

/** The faces, painted back to front: the block's three sides, then inside
 *  the cut the wall facing left, the one facing right and the floor. */
export const MARK_FACES = [
  ["32,4 56.25,18 32,32 7.75,18", "#c99bff"],
  ["7.75,18 32,32 32,60 7.75,46", "#8d44ec"],
  ["32,32 56.25,18 56.25,46 32,60", "#5116a8"],
  ["19.39,24.72 32,17.44 32,32 19.39,39.28", "#d9bffc"],
  ["44.61,24.72 32,17.44 32,32 44.61,39.28", "#f6eeff"],
  ["32,46.56 19.39,39.28 32,32 44.61,39.28", "#ffffff"],
] as const;

/** White light along the top's back edges and the cut's top lip. */
export const MARK_SHINE = [
  ["M7.75 18L32 4L56.25 18", 1.1, 0.85],
  ["M44.61 24.72L32 17.44L19.39 24.72", 1.3, 0.6],
] as const;

/** The outline: ink on a light page, pale lavender on a dark one. The
 *  favicons draw it thicker (3.6, and 4.4 at 16 px) so it holds when tiny. */
export const MARK_RIM = { width: 2.6, light: "#2a0d57", dark: "#d8b4fe" };
