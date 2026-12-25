import type { LiveVisitor } from "./types";

// How the dashboard turns open tabs into people. A person is one browser,
// however many tabs it has open. They are here now if one of their tabs is in
// view, or was within the last two minutes (they may have switched to their
// editor while a diagram generates). Background tabs left open for longer
// still count as tabs, not as people here. A tab says it went out of view a
// few seconds after it did (HIDDEN_REPORT_MS, which must stay shorter than
// RECENT_MS), and the two minutes run from when it really went.
//
// The presence worker (workers/presence) imports this file too, so the daily
// peak it records and the count the dashboard shows use the same rule.

export const RECENT_MS = 120_000;

export function isHere(
  visitor: Pick<LiveVisitor, "v" | "h">,
  now: number,
): boolean {
  return visitor.v === 1 || (visitor.h > 0 && now - visitor.h < RECENT_MS);
}

/** When a tab was last in view: one that is now comes after any other. */
function lastInView(visitor: Pick<LiveVisitor, "v" | "h">): number {
  return visitor.v === 1 ? Infinity : visitor.h;
}

/** One entry per person here now: their most recently viewed tab. */
export function peopleHere<T extends Pick<LiveVisitor, "b" | "v" | "h">>(
  visitors: Iterable<T>,
  now: number,
): T[] {
  const people = new Map<string, T>();
  for (const visitor of visitors) {
    if (!isHere(visitor, now)) continue;
    const seen = people.get(visitor.b);
    if (!seen || lastInView(visitor) > lastInView(seen))
      people.set(visitor.b, visitor);
  }
  return [...people.values()];
}

/**
 * A visitor as a worker of any version sends it: tabs from before browser
 * ids, hidden times, time zones or coordinates existed get neutral values.
 */
export function normalizeVisitor(
  raw: Partial<LiveVisitor> & Pick<LiveVisitor, "id">,
): LiveVisitor {
  const number = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    id: raw.id,
    b: raw.b || raw.id,
    p: raw.p || "/",
    v: raw.v === 0 ? 0 : 1,
    h: raw.h ?? 0,
    z: raw.z ?? "",
    iz: raw.iz ?? "",
    d: raw.d === "m" ? "m" : "d",
    c: raw.c ?? "",
    r: raw.r ?? "",
    ct: raw.ct ?? "",
    la: number(raw.la),
    lo: number(raw.lo),
    ref: raw.ref ?? "",
    t: raw.t ?? 0,
  };
}
