// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";

import {
  cacheDiagramPreview,
  clearDiagramPreviewCacheForTest,
  formatGeneratedAgo,
  formatGeneratedAt,
  formatGeneratedAtUtc,
  getCachedDiagramPreview,
  getHoverPreviewAnchor,
} from "~/components/browse-catalog-shared";

describe("browse diagram preview cache", () => {
  afterEach(() => {
    clearDiagramPreviewCacheForTest();
  });

  it("bounds cached diagrams and keeps recently read entries", () => {
    for (let index = 0; index <= 60; index += 1) {
      cacheDiagramPreview(`owner/repo-${index}`, { chart: `diagram-${index}` });
    }

    expect(getCachedDiagramPreview("owner/repo-0")).toBeUndefined();
    expect(getCachedDiagramPreview("owner/repo-1")?.chart).toBe("diagram-1");

    cacheDiagramPreview("owner/repo-61", { chart: "diagram-61" });

    expect(getCachedDiagramPreview("owner/repo-1")?.chart).toBe("diagram-1");
    expect(getCachedDiagramPreview("owner/repo-2")).toBeUndefined();
  });
});

describe("browse generated timestamps", () => {
  it("provides a deterministic UTC label for server rendering", () => {
    expect(formatGeneratedAtUtc("2026-07-17T05:36:00.000Z")).toBe(
      "Jul 17, 2026, 5:36 AM UTC",
    );
    expect(formatGeneratedAtUtc("2026-07-17T17:06:00.000Z")).toBe(
      "Jul 17, 2026, 5:06 PM UTC",
    );
  });

  it("handles malformed stored timestamps without crashing the catalog", () => {
    expect(formatGeneratedAt("not-a-date")).toBe("Unknown");
    expect(formatGeneratedAtUtc("not-a-date")).toBe("Unknown");
  });
});

describe("browse relative times", () => {
  const now = Date.parse("2026-07-17T12:00:00.000Z");

  it("says how long ago in plain words, then the date", () => {
    expect(formatGeneratedAgo("2026-07-17T11:59:40.000Z", now)).toBe(
      "just now",
    );
    expect(formatGeneratedAgo("2026-07-17T11:57:00.000Z", now)).toBe(
      "3 min ago",
    );
    expect(formatGeneratedAgo("2026-07-17T07:00:00.000Z", now)).toBe(
      "5 hr ago",
    );
    expect(formatGeneratedAgo("2026-07-16T10:00:00.000Z", now)).toBe(
      "yesterday",
    );
    expect(formatGeneratedAgo("2026-07-12T12:00:00.000Z", now)).toBe(
      "5 days ago",
    );
    expect(formatGeneratedAgo("2026-01-02T12:00:00.000Z", now)).toMatch(/2026/);
    expect(formatGeneratedAgo("not-a-date", now)).toBe("Unknown");
  });
});

describe("browse hover preview placement", () => {
  // A tray of 60px listings from y=400, names ending at 500, facts from 1000.
  const listing = (index: number, leftEnd = 500) => ({
    top: 400 + index * 60,
    bottom: 460 + index * 60,
    leftEnd,
    rightStart: 1000,
  });
  const rows = Array.from({ length: 10 }, (_, index) => listing(index));
  const base = {
    guardBottom: 380,
    hovered: rows[3]!,
    rows,
    trayLeft: 200,
    trayRight: 1380,
    viewportHeight: 900,
    viewportWidth: 1440,
  };
  it("sits right of the names, clear of the facts, centred on the row", () => {
    // 452 wide: a 285px diagram under its 46px head.
    expect(getHoverPreviewAnchor(base)).toEqual({
      left: 532,
      top: Math.round(610 - 331 / 2),
      width: 1000 - 16 - 532,
      placement: "beside",
    });
  });

  it("clears the longest name it would cover, narrowing to fit", () => {
    const long = rows.map((row, index) =>
      index === 5 ? listing(5, 600) : row,
    );
    expect(getHoverPreviewAnchor({ ...base, rows: long })).toMatchObject({
      left: 632,
      width: 1000 - 16 - 632,
      placement: "beside",
    });
  });

  it("never covers any part of the ad row", () => {
    const ad = {
      top: 520,
      bottom: 580,
      leftEnd: 560,
      rightStart: 1100,
      sponsor: true,
    };
    const withAd = [rows[0]!, rows[1]!, ad, ...rows.slice(3)];
    const anchor = getHoverPreviewAnchor({ ...base, rows: withAd })!;
    expect(anchor.left).toBe(592);
    expect(anchor.left + anchor.width).toBeLessThanOrEqual(1000 - 16);
  });

  it("never rises over the search and filters", () => {
    expect(
      getHoverPreviewAnchor({ ...base, hovered: rows[0]! })?.top,
    ).toBeGreaterThanOrEqual(392);
  });

  it("moves below the row when the names leave no room beside it", () => {
    const tight = rows.map((row, index) =>
      index <= 4 ? listing(index, 700) : row,
    );
    expect(
      getHoverPreviewAnchor({ ...base, rows: tight, hovered: tight[0]! }),
    ).toEqual({ left: 732, top: 468, width: 460, placement: "below" });
  });

  it("sits over the facts when neither below nor above has room", () => {
    // A 1080p window: the rows just under the search, names too long for
    // the gap beside them, too low for below and too high for above.
    const tight = rows.map((row) => ({ ...row, leftEnd: 700 }));
    const anchor = getHoverPreviewAnchor({
      ...base,
      rows: tight,
      hovered: tight[3]!,
      viewportHeight: 820,
    });
    expect(anchor).toEqual({
      left: 732,
      top: Math.round(610 - 336 / 2),
      width: 460,
      placement: "beside",
    });
  });

  it("goes over the search rather than show nothing", () => {
    const anchor = getHoverPreviewAnchor({
      ...base,
      guardBottom: 600,
      viewportHeight: 800,
    });
    expect(anchor.top).toBeGreaterThanOrEqual(16);
    expect(anchor.top + 331).toBeLessThanOrEqual(800 - 16);
    expect(anchor.width).toBeGreaterThanOrEqual(300);
  });

  it("narrows to fit a short window", () => {
    const anchor = getHoverPreviewAnchor({
      ...base,
      rows: rows.map((row) => ({ ...row, leftEnd: 700 })),
      hovered: { ...rows[3]!, leftEnd: 700 },
      guardBottom: 0,
      viewportHeight: 300,
    });
    expect(anchor.width).toBeGreaterThanOrEqual(300);
    expect(anchor.width).toBeLessThan(460);
  });

  it("always finds a place, even in a tiny window", () => {
    const row = { top: 80, bottom: 140, leftEnd: 500, rightStart: 1000 };
    const anchor = getHoverPreviewAnchor({
      ...base,
      hovered: row,
      rows: [row],
      guardBottom: 0,
      viewportHeight: 200,
    });
    expect(anchor).toMatchObject({ placement: "beside", left: 532 });
    expect(anchor.width).toBeGreaterThanOrEqual(300);
  });
});
