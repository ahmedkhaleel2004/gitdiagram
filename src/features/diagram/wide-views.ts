/**
 * How the repository page holds its diagram, on trial: the container
 * (`layout`: a card, straight on the page, a band edge to edge, the whole
 * first screen) and how a diagram too wide to read across the page opens
 * (`reading`).
 * Picked with `?view=<id>` or the switcher pill (wide-view-switcher.tsx),
 * which shows on preview hosts or with the parameter. DEFAULT_WIDE_VIEW
 * is what every visitor gets. The workspace and the viewer
 * (repository-workspace.tsx, mermaid-diagram.tsx) read the one on show and
 * re-lay themselves out live.
 *
 * `reading`: "whole" fits the whole diagram across, however small;
 * "compact" lays it out narrower and taller first, so all of it fits
 * bigger; "compactZoom" does that, then opens zoomed in on its start if
 * the names would still be small; "zoom" opens zoomed in on its start
 * whenever the whole would be small, like a map.
 */
export const WIDE_VIEWS = [
  {
    id: "a",
    name: "In a card · whole width",
    note: "Before: the whole diagram shrinks to fit inside the card.",
    layout: "card",
    reading: "whole",
  },
  {
    id: "b",
    name: "In a card · opens zoomed in",
    note: "Too small to read whole? It opens zoomed in at the start, the sides cut off; drag for the rest.",
    layout: "card",
    reading: "zoom",
  },
  {
    id: "c",
    name: "In a card · compact layout",
    note: "Today. Laid out narrower and taller, so all of it fits bigger; nothing overlaps.",
    layout: "card",
    reading: "compact",
  },
  {
    id: "d",
    name: "In a card · compact, zooms if small",
    note: "Laid out narrower; still too small? It opens zoomed in at the start.",
    layout: "card",
    reading: "compactZoom",
  },
  {
    id: "page",
    name: "On the page",
    note: "No card. Laid out narrower and taller, so all of it fits bigger.",
    layout: "page",
    reading: "compact",
  },
  {
    id: "edge",
    name: "Edge to edge",
    note: "A band across the whole window, laid out narrower. Still too small? It opens zoomed in at the start; drag for the rest.",
    layout: "edge",
    reading: "compactZoom",
  },
  {
    id: "screen",
    name: "Fills the screen",
    note: "Fills the first screen, like a map: opens zoomed in at the start, drag for the rest. The text starts below.",
    layout: "screen",
    reading: "zoom",
  },
] as const;

export type WideViewId = (typeof WIDE_VIEWS)[number]["id"];
export type WideViewReading = (typeof WIDE_VIEWS)[number]["reading"];
export type WideViewLayout = (typeof WIDE_VIEWS)[number]["layout"];

// The owner's pick: in a card, laid out compact.
export const DEFAULT_WIDE_VIEW: WideViewId = "c";
export const PICKED_WIDE_VIEW: WideViewId = "c";

const view = (id: WideViewId) => WIDE_VIEWS.find((each) => each.id === id)!;

/** How the view on show opens a wide diagram. */
export function wideViewReading(id: WideViewId): WideViewReading {
  return view(id).reading;
}

/** What holds the diagram in the view on show. */
export function wideViewLayout(id: WideViewId): WideViewLayout {
  return view(id).layout;
}

const CHANGE = "gitdiagram:view";

function isWideView(value: unknown): value is WideViewId {
  return WIDE_VIEWS.some(({ id }) => id === value);
}

/** The one on show: the address's `?view=`, else the default. */
export function currentWideView(): WideViewId {
  const asked = new URLSearchParams(location.search).get("view");
  // "card" was the first name of "a".
  if (asked === "card") return "a";
  return isWideView(asked) ? asked : DEFAULT_WIDE_VIEW;
}

export function subscribeWideView(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("popstate", onChange);
  };
}

/** Shows `id`, in place: the address changes, the page does not reload. */
export function chooseWideView(id: WideViewId) {
  const url = new URL(location.href);
  url.searchParams.set("view", id);
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event(CHANGE));
}
