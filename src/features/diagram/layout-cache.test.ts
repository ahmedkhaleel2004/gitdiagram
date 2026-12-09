// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CarvedLayout } from "~/features/diagram/carved-layout";

const layout = (title: string): CarvedLayout => ({
  viewBox: { x: 0, y: 0, w: 100, h: 50 },
  groups: [],
  nodes: [
    {
      id: "a",
      x: 0,
      y: 0,
      w: 40,
      h: 20,
      title,
      detail: null,
      file: null,
      href: null,
      tone: "toneBlue",
      shape: "rect",
    },
  ],
  edges: [],
  labels: [],
});

const source = { chart: "flowchart TD\n  a --> b", dark: false, width: 800 };

describe("layout cache", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("gives back, after a reload, the layout this browser worked out", async () => {
    const first = await import("./layout-cache");
    first.keepLayout(source, layout("A"));
    vi.resetModules();
    const reloaded = await import("./layout-cache");
    expect(reloaded.readLayout(source)).toEqual(layout("A"));
  });

  it("misses on any other diagram, theme or width", async () => {
    const cache = await import("./layout-cache");
    cache.keepLayout(source, layout("A"));
    expect(cache.readLayout({ ...source, chart: "flowchart TD\n  a" })).toBe(
      null,
    );
    expect(cache.readLayout({ ...source, dark: true })).toBe(null);
    expect(cache.readLayout({ ...source, width: 801 })).toBe(null);
  });

  it("misses when the layout code changed", async () => {
    const cache = await import("./layout-cache");
    cache.keepLayout(source, layout("A"));
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION", "another-build");
    const changed = await import("./layout-cache");
    expect(changed.readLayout(source)).toBe(null);
    vi.unstubAllEnvs();
  });

  it("keeps only the most recent layouts", async () => {
    const cache = await import("./layout-cache");
    for (let i = 0; i < 30; i++)
      cache.keepLayout({ ...source, chart: `chart ${i}` }, layout(`${i}`));
    const kept = Object.keys(localStorage).filter((key) =>
      key.startsWith("gitdiagram:layout:"),
    );
    expect(kept).toHaveLength(24);
  });

  it("ignores a broken entry", async () => {
    const cache = await import("./layout-cache");
    localStorage.setItem(
      `gitdiagram:layout:${cache.layoutKey(source)}`,
      "{not json",
    );
    expect(cache.readLayout(source)).toBe(null);
  });
});
