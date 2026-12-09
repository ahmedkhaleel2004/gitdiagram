/**
 * How the full-screen viewer on a phone (Explore) meets the screen's
 * edges, on trial: "card" keeps the drawing in a rounded tray under the
 * title, its sides fading where it runs on; "fade" runs it the whole
 * height of the screen, under the title and the keys, which float on a
 * soft blur that fades into the drawing at the top and the bottom.
 * Picked with `?edge=<id>` (the pill on preview hosts). DEFAULT_EXPLORE_EDGE
 * is what every visitor gets.
 */
export const EXPLORE_EDGES = [
  {
    id: "card",
    name: "Card",
    note: "Today. The drawing sits in a rounded tray under the title.",
  },
  {
    id: "fade",
    name: "Full height",
    note: "The drawing runs the whole screen; the top and bottom blur and fade under the keys.",
  },
] as const;

export type ExploreEdgeId = (typeof EXPLORE_EDGES)[number]["id"];

export const DEFAULT_EXPLORE_EDGE: ExploreEdgeId = "card";

const CHANGE = "gitdiagram:edge";

export function isExploreEdge(value: unknown): value is ExploreEdgeId {
  return EXPLORE_EDGES.some(({ id }) => id === value);
}

/** The one on show: the address's `?edge=`, else the default. */
export function currentExploreEdge(): ExploreEdgeId {
  const asked = new URLSearchParams(location.search).get("edge");
  return isExploreEdge(asked) ? asked : DEFAULT_EXPLORE_EDGE;
}

export function subscribeExploreEdge(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("popstate", onChange);
  };
}

/** Shows `id`, kept in the address (`?edge=`) so a reload keeps it. */
export function chooseExploreEdge(id: ExploreEdgeId) {
  const url = new URL(location.href);
  url.searchParams.set("edge", id);
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event(CHANGE));
}
