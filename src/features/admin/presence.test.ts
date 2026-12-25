// @vitest-environment node
import { describe, expect, it } from "vitest";

import { isHere, normalizeVisitor, peopleHere, RECENT_MS } from "./presence";
import type { LiveVisitor } from "./types";

const NOW = 1_800_000_000_000;
const tab = (overrides: Partial<LiveVisitor>): LiveVisitor => ({
  id: Math.random().toString(36).slice(2, 10),
  b: "browser1",
  p: "/",
  v: 1,
  h: 0,
  z: "",
  iz: "",
  d: "d",
  c: "US",
  r: "CA",
  ct: "San Francisco",
  la: null,
  lo: null,
  ref: "",
  t: NOW - 60_000,
  ...overrides,
});

describe("people here now", () => {
  it("counts a browser's tabs as one person", () => {
    const tabs = [tab({}), tab({ v: 0, h: NOW - 10_000 }), tab({ b: "b2" })];
    expect(peopleHere(tabs, NOW)).toHaveLength(2);
  });

  it("keeps someone who looked away briefly, not a long-forgotten tab", () => {
    expect(peopleHere([tab({ v: 0, h: NOW - 30_000 })], NOW)).toHaveLength(1);
    expect(
      peopleHere([tab({ v: 0, h: NOW - RECENT_MS - 1 })], NOW),
    ).toHaveLength(0);
    // Tabs from before hidden times were recorded report 0.
    expect(peopleHere([tab({ v: 0, h: 0 })], NOW)).toHaveLength(0);
  });

  it("counts a tab in view, or out of view for under two minutes", () => {
    expect(isHere({ v: 1, h: 0 }, NOW)).toBe(true);
    expect(isHere({ v: 0, h: NOW - RECENT_MS + 1 }, NOW)).toBe(true);
    expect(isHere({ v: 0, h: NOW - RECENT_MS }, NOW)).toBe(false);
  });

  it("shows the page a person is looking at", () => {
    const [person] = peopleHere(
      [tab({ v: 0, h: NOW - 5_000, p: "/old" }), tab({ p: "/now" })],
      NOW,
    );
    expect(person?.p).toBe("/now");
  });

  it("shows the page a person looked at last when no tab is in view", () => {
    const older = tab({ v: 0, h: NOW - 100_000, p: "/older" });
    const newer = tab({ v: 0, h: NOW - 5_000, p: "/newer" });
    expect(peopleHere([older, newer], NOW)).toEqual([newer]);
    expect(peopleHere([newer, older], NOW)).toEqual([newer]);
  });
});

describe("visitors from any worker version", () => {
  it("fills what older workers did not send", () => {
    const visitor = normalizeVisitor({
      id: "abc12345",
      p: "/x",
      v: 0,
    } as LiveVisitor);
    expect(visitor).toMatchObject({
      b: "abc12345",
      h: 0,
      z: "",
      iz: "",
      la: null,
      lo: null,
      v: 0,
    });
    expect(normalizeVisitor(tab({ la: 51.5, lo: -0.12 })).la).toBe(51.5);
  });
});
