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
      cacheDiagramPreview(`owner/repo-${index}`, `diagram-${index}`);
    }

    expect(getCachedDiagramPreview("owner/repo-0")).toBeUndefined();
    expect(getCachedDiagramPreview("owner/repo-1")).toBe("diagram-1");

    cacheDiagramPreview("owner/repo-61", "diagram-61");

    expect(getCachedDiagramPreview("owner/repo-1")).toBe("diagram-1");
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
  const base = {
    guardBottom: 400,
    nameRight: 500,
    rowBottom: 620,
    rowTop: 560,
    trayLeft: 200,
    trayRight: 1380,
    viewportHeight: 900,
    viewportWidth: 1440,
  };

  it("sits beside the row's name, centred on the row", () => {
    expect(getHoverPreviewAnchor(base)).toEqual({
      left: 540,
      top: 420,
      placement: "beside",
    });
  });

  it("never rises over the search and filters", () => {
    expect(
      getHoverPreviewAnchor({ ...base, rowTop: 420, rowBottom: 480 }),
    ).toEqual({ left: 540, top: 412, placement: "beside" });
  });

  it("keeps a long name's preview inside the tray", () => {
    expect(getHoverPreviewAnchor({ ...base, nameRight: 1300 })?.left).toBe(
      1380 - 460 - 8,
    );
  });

  it("moves clear of the row when beside the name would cover its stars", () => {
    const tight = { ...base, factsLeft: 1000, guardBottom: 0 };
    expect(
      getHoverPreviewAnchor({ ...tight, rowTop: 100, rowBottom: 160 }),
    ).toEqual({ left: 540, top: 168, placement: "below" });
    // Near the bottom of the window: above the row instead.
    expect(getHoverPreviewAnchor(tight)).toEqual({
      left: 540,
      top: 560 - 8 - 340,
      placement: "above",
    });
  });

  it("shows none when there is no room below the controls", () => {
    expect(
      getHoverPreviewAnchor({ ...base, guardBottom: 600, viewportHeight: 800 }),
    ).toBeNull();
  });
});
