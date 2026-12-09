import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  RELEVANCE_ROTATION_POOL,
  relevanceRotation,
  type BrowseIndexEntry,
} from "~/features/browse/catalog";

const mocks = vi.hoisted(() => ({
  readBrowseIndex: vi.fn(),
  readRecentBrowseIndex: vi.fn(),
}));

// A stale-while-revalidate data cache here once froze the Newest list: the
// module must not put one back between the page and storage.
vi.mock("next/cache", () => {
  throw new Error("browse-index-cache must not use Next's data cache");
});

vi.mock("~/server/storage/browse-diagrams", () => ({
  RECENT_BROWSE_INDEX_SIZE: 2_000,
  STARRED_BROWSE_INDEX_SIZE: 1_000,
  RELEVANT_BROWSE_INDEX_SIZE: 1_000,
  readBrowseIndex: mocks.readBrowseIndex,
  readRecentBrowseIndex: mocks.readRecentBrowseIndex,
}));

vi.mock("~/server/storage/artifact-store", () => ({
  getPublicDiagramPreview: vi.fn(),
}));

const oldEntries: BrowseIndexEntry[] = [
  {
    username: "old",
    repo: "repo",
    lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
    stargazerCount: 1,
  },
];
const freshEntries: BrowseIndexEntry[] = [
  {
    username: "fresh",
    repo: "repo",
    lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
    stargazerCount: 2,
  },
];

describe("browse data cache", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.readRecentBrowseIndex.mockResolvedValue(null);
  });

  it("serves default pages from the small recent shard", async () => {
    const recentEntries = Array.from({ length: 20 }, (_, index) => ({
      username: "recent",
      repo: `repo-${index}`,
      lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
      stargazerCount: index,
    }));
    mocks.readRecentBrowseIndex.mockResolvedValue({
      entries: recentEntries,
      total: 81_178,
    });
    const data = await import("~/server/browse-index-cache");

    await expect(
      data.getCachedBrowsePage({ sort: "recent_desc" }),
    ).resolves.toMatchObject({
      items: recentEntries,
      total: 81_178,
      totalPages: 4_059,
    });
    expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
  });

  it("serves the default and most-starred pages from the manifest's own lists", async () => {
    const list = (name: string, length: number) =>
      Array.from({ length }, (_, index) => ({
        username: name,
        repo: `repo-${index}`,
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 1_000 - index,
        language: "Go",
      }));
    const starred = list("starred", 20);
    const relevant = list("relevant", RELEVANCE_ROTATION_POOL);
    mocks.readRecentBrowseIndex.mockResolvedValue({
      entries: [],
      total: 81_178,
      starred,
      relevant,
    });
    const data = await import("~/server/browse-index-cache");

    // The default order is this hour's draw of the manifest's whole pool:
    // the same for every reader of the hour, another one the hour before.
    const first = await data.getCachedBrowsePage({});
    expect(first).toMatchObject({ total: 81_178, sort: "relevance" });
    expect(first?.rotation).toBeGreaterThanOrEqual(relevanceRotation() - 1);
    expect(first?.items).toHaveLength(20);
    for (const item of first?.items ?? []) expect(relevant).toContain(item);
    const hour = first!.rotation!;
    expect((await data.getCachedBrowsePage({ rotation: hour }))?.items).toEqual(
      first?.items,
    );
    const before = await data.getCachedBrowsePage({ rotation: hour - 1 });
    expect(before?.rotation).toBe(hour - 1);
    expect(before?.items).not.toEqual(first?.items);
    await expect(
      data.getCachedBrowsePage({ sort: "stars_desc" }),
    ).resolves.toMatchObject({
      items: starred,
      total: 81_178,
      sort: "stars_desc",
    });
    expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
  });

  it("reads the recent index from storage again once its five minutes are up", async () => {
    vi.useFakeTimers();
    try {
      const recent = (repo: string, total: number) => ({
        entries: Array.from({ length: 20 }, (_, index) => ({
          username: "recent",
          repo: `${repo}-${index}`,
          lastSuccessfulAt: "2026-10-05T18:47:37.914Z",
          stargazerCount: 0,
        })),
        total,
      });
      mocks.readRecentBrowseIndex
        .mockResolvedValueOnce(recent("older", 175_390))
        .mockResolvedValueOnce(recent("newer", 175_548));
      const data = await import("~/server/browse-index-cache");

      await expect(
        data.getCachedBrowsePage({ sort: "recent_desc" }),
      ).resolves.toMatchObject({
        total: 175_390,
      });
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
      await expect(
        data.getCachedBrowsePage({ sort: "recent_desc" }),
      ).resolves.toMatchObject({
        total: 175_390,
      });
      expect(mocks.readRecentBrowseIndex).toHaveBeenCalledTimes(1);

      // The first request after expiry gets the new index itself, not the
      // old one with a refresh left running behind it.
      await vi.advanceTimersByTimeAsync(61 * 1000);
      await expect(
        data.getCachedBrowsePage({ sort: "recent_desc" }),
      ).resolves.toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ repo: "newer-0" }),
        ]),
        total: 175_548,
      });
      expect(mocks.readRecentBrowseIndex).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the recent index when a diagram run revalidates it", async () => {
    mocks.readRecentBrowseIndex
      .mockResolvedValueOnce({ entries: oldEntries, total: 1 })
      .mockResolvedValueOnce({ entries: freshEntries, total: 1 });
    const data = await import("~/server/browse-index-cache");

    await expect(
      data.getCachedBrowsePage({ sort: "recent_desc" }),
    ).resolves.toMatchObject({
      total: 1,
    });
    data.revalidateBrowseIndexCache();
    await expect(
      data.getCachedBrowsePage({ sort: "recent_desc" }),
    ).resolves.toMatchObject({
      items: freshEntries,
    });
  });

  it("does not let a read invalidated in flight repopulate stale data", async () => {
    let resolveOldRead!: (entries: BrowseIndexEntry[]) => void;
    const oldRead = new Promise<BrowseIndexEntry[]>((resolve) => {
      resolveOldRead = resolve;
    });
    mocks.readBrowseIndex
      .mockReturnValueOnce(oldRead)
      .mockResolvedValueOnce(freshEntries);
    const data = await import("~/server/browse-index-cache");

    const firstRead = data.getCachedBrowseIndex();
    data.revalidateBrowseIndexCache();
    await expect(data.getCachedBrowseIndex()).resolves.toBe(freshEntries);
    resolveOldRead(oldEntries);

    await expect(firstRead).resolves.toBe(oldEntries);
    await expect(data.getCachedBrowseIndex()).resolves.toBe(freshEntries);
    expect(mocks.readBrowseIndex).toHaveBeenCalledTimes(2);
  });

  it("caps full-index expiry to the reused recent manifest's own expiry", async () => {
    vi.useFakeTimers();
    try {
      const manifestAtZero = {
        entries: Array.from({ length: 20 }, (_, index) => ({
          username: "recent",
          repo: `repo-${index}`,
          lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
          stargazerCount: 1,
        })),
        total: 100,
      };
      mocks.readRecentBrowseIndex.mockResolvedValue(manifestAtZero);
      mocks.readBrowseIndex
        .mockResolvedValueOnce(oldEntries)
        .mockResolvedValueOnce(freshEntries);
      const data = await import("~/server/browse-index-cache");

      // t = 0:00 — cache recent manifest (expires at t = 5:00).
      await data.getCachedBrowsePage({ sort: "recent_desc" });
      expect(mocks.readRecentBrowseIndex).toHaveBeenCalledTimes(1);

      // t = 4:59 — first full-index search reuses the manifest's snapshot hint.
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000 + 59 * 1000);
      await expect(data.getCachedBrowseIndex()).resolves.toBe(oldEntries);
      expect(mocks.readBrowseIndex).toHaveBeenCalledTimes(1);
      expect(mocks.readBrowseIndex).toHaveBeenLastCalledWith(manifestAtZero);

      // t = 5:01 — past the manifest's 5-minute lifetime: full index must NOT
      // stay cached until 9:59; it must re-read from storage without the expired hint.
      await vi.advanceTimersByTimeAsync(2 * 1000);
      await expect(data.getCachedBrowseIndex()).resolves.toBe(freshEntries);
      expect(mocks.readBrowseIndex).toHaveBeenCalledTimes(2);
      expect(mocks.readBrowseIndex).toHaveBeenLastCalledWith();
    } finally {
      vi.useRealTimers();
    }
  });
});
