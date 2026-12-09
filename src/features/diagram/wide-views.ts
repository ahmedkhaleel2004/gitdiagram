/**
 * Ways to open a diagram too wide to read across the page, on trial: picked
 * with `?view=<id>` or the switcher pill (wide-view-switcher.tsx), which
 * shows on preview hosts or with the parameter. The first is what every
 * visitor gets until one is chosen. The diagram viewer
 * (mermaid-diagram.tsx) reads the one on show and re-lays itself out live.
 */
export const WIDE_VIEWS = [
  { id: "a", name: "Now", note: "The whole diagram across the page" },
  {
    id: "b",
    name: "Readable floor",
    note: "Opens readable on its entry, the sides past the frame",
  },
  {
    id: "c",
    name: "Compact",
    note: "Laid out narrower and taller, all of it in view",
  },
  {
    id: "d",
    name: "Compact + floor",
    note: "Compact, then readable on its entry if still too small",
  },
] as const;

export type WideViewId = (typeof WIDE_VIEWS)[number]["id"];

export const DEFAULT_WIDE_VIEW: WideViewId = "a";
export const PICKED_WIDE_VIEW: WideViewId = "d";

const CHANGE = "gitdiagram:view";

export function isWideView(value: unknown): value is WideViewId {
  return WIDE_VIEWS.some(({ id }) => id === value);
}

/** The one on show: the address's `?view=`, else the default. */
export function currentWideView(): WideViewId {
  const asked = new URLSearchParams(location.search).get("view");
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
