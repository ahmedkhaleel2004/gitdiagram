import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  RELEVANCE_ROTATION_POOL,
  relevanceRotation,
  type BrowseIndexEntry,
} from "~/features/browse/catalog";
import { RUN_LOCAL_HEADER } from "~/lib/cloudflare-edge";

const mocks = vi.hoisted(() => ({
  readBrowseIndex: vi.fn(),
  readRecentBrowseIndex: vi.fn(),
  browseIndexHasCompactCopy: vi.fn(() => false),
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
  browseIndexHasCompactCopy: mocks.browseIndexHasCompactCopy,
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

  it("refreshes Newest ahead of expiry without reading the full index", async () => {
    const { getCachedRecentBrowseIndex } = await import("./browse-index-cache");
    mocks.readRecentBrowseIndex
      .mockResolvedValueOnce({ entries: oldEntries, total: 1 })
      .mockResolvedValueOnce({ entries: freshEntries, total: 1 });
    expect((await getCachedRecentBrowseIndex())?.entries).toEqual(oldEntries);
    await getCachedRecentBrowseIndex({ refresh: true });
    expect((await getCachedRecentBrowseIndex())?.entries).toEqual(freshEntries);
    expect(mocks.readRecentBrowseIndex).toHaveBeenCalledTimes(2);
    expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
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

  describe("with the shared search copy", () => {
    const CONTEXT = Symbol.for("__cloudflare-context__");
    const globals = globalThis as Record<symbol, unknown>;
    const page = { items: freshEntries, total: 1, page: 1 };
    let errors: ReturnType<typeof vi.spyOn>;
    let logs: ReturnType<typeof vi.spyOn>;
    const copy = vi.fn<(request: Request) => Promise<Response>>();

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      errors = vi.spyOn(console, "error").mockImplementation(() => {});
      logs = vi.spyOn(console, "log").mockImplementation(() => {});
      copy.mockReset().mockImplementation(async () => Response.json(page));
      mocks.readBrowseIndex.mockResolvedValue(oldEntries);
      globals[CONTEXT] = {
        env: {
          BROWSE_SEARCH: {
            idFromName: (name: string) => name,
            get: () => ({ fetch: copy }),
          },
        },
      };
    });
    afterEach(() => {
      vi.useRealTimers();
      errors.mockRestore();
      logs.mockRestore();
      delete globals[CONTEXT];
    });

    it("sends it the search as asked and never loads the index here", async () => {
      const data = await import("~/server/browse-index-cache");
      expect(
        await data.getCachedBrowsePage({ q: "Re act", page: "2" }),
      ).toEqual(page);
      expect(await data.warmBrowseSearchIndex()).toBe(true);
      expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
      const [search, warmUp] = copy.mock.calls.map(([request]) => request);
      expect(await search!.json()).toEqual({
        query: { q: "Re act", page: "2", rotation: relevanceRotation() },
        maxAgeMs: 5 * 60 * 1000,
      });
      expect(warmUp!.method).toBe("GET");
    });

    it("accepts nothing checked before this instance's index was revalidated", async () => {
      const data = await import("~/server/browse-index-cache");
      data.revalidateBrowseIndexCache();
      vi.advanceTimersByTime(1_500);
      await data.getCachedBrowsePage({ q: "react" });
      expect(await copy.mock.calls[0]![0].json()).toMatchObject({
        maxAgeMs: 1_500,
      });
    });

    it.each([
      ["still loading", async () => new Response(null, { status: 204 }), 2],
      ["failing", async () => new Response(null, { status: 500 }), 1],
      [
        "down",
        async () => {
          throw new Error("object reset");
        },
        1,
      ],
      [
        "hanging",
        (request: Request) =>
          new Promise<Response>((_, reject) =>
            request.signal.addEventListener("abort", () =>
              reject(new Error("timed out")),
            ),
          ),
        1,
      ],
    ] as const)(
      "reads the index itself when it is %s, logged",
      async (_, answer, asks) => {
        copy.mockImplementation(answer);
        const data = await import("~/server/browse-index-cache");
        const first = await data.getCachedBrowsePage({ q: "old" });
        expect(first?.items).toEqual(oldEntries);
        // A failure is an error (never sampled away); loading is not one.
        if (asks === 2) {
          expect(errors).not.toHaveBeenCalled();
          expect(logs).toHaveBeenCalledWith(
            expect.stringContaining("browse.search_copy.loading"),
          );
        } else
          expect(errors).toHaveBeenCalledWith(
            expect.stringContaining("browse.search_copy.failed"),
          );
        // This instance's own copy answers now, without asking again.
        await data.getCachedBrowsePage({ q: "old" });
        expect(copy).toHaveBeenCalledTimes(1);
        // Without one, only a copy that said it was loading is asked at once.
        data.revalidateBrowseIndexCache();
        await data.getCachedBrowsePage({ q: "old" });
        expect(copy).toHaveBeenCalledTimes(asks);
        data.revalidateBrowseIndexCache();
        vi.advanceTimersByTime(10_001);
        await data.getCachedBrowsePage({ q: "old" });
        expect(copy).toHaveBeenCalledTimes(asks + 1);
      },
    );

    it.each([
      [
        "next to it, on the placed server",
        { BROWSE_INDEX_MANIFEST_ONLY: "1" },
        250,
      ],
      ["where the visitor is, maybe an ocean away", {}, 1_000],
    ])("gives it its time %s", async (_, vars, deadline) => {
      const { env } = globals[CONTEXT] as { env: Record<string, unknown> };
      Object.assign(env, vars);
      const timeout = vi.spyOn(AbortSignal, "timeout");
      const data = await import("~/server/browse-index-cache");
      await data.getCachedBrowsePage({ q: "react" });
      expect(timeout.mock.calls).toEqual([[deadline]]);
      timeout.mockRestore();
    });

    it("says once, as an error, that a Worker lacks the binding", async () => {
      globals[CONTEXT] = { env: {} };
      const data = await import("~/server/browse-index-cache");
      for (const q of ["old", "repo"]) {
        await data.getCachedBrowsePage({ q });
        data.revalidateBrowseIndexCache();
      }
      expect(errors.mock.calls).toEqual([
        [expect.stringContaining("browse.search_copy.absent")],
      ]);
    });

    it("warms this instance's own copy when the shared one cannot answer", async () => {
      copy.mockImplementation(async () => new Response(null, { status: 503 }));
      mocks.readRecentBrowseIndex.mockResolvedValue({ entries: [], total: 1 });
      mocks.browseIndexHasCompactCopy.mockReturnValueOnce(true);
      const data = await import("~/server/browse-index-cache");
      expect(await data.warmBrowseSearchIndex()).toBe(true);
      expect(mocks.readBrowseIndex).toHaveBeenCalledTimes(1);
    });
  });

  describe("on the placed server (manifest only)", () => {
    const CONTEXT = Symbol.for("__cloudflare-context__");
    const globals = globalThis as Record<symbol, unknown>;
    let asked: Request[] = [];
    const localAnswer = {
      items: freshEntries,
      total: 300_000,
      page: 1,
      pageSize: 20,
      totalPages: 15_000,
      sort: "relevance",
      q: "",
      minStars: 0,
    };

    beforeEach(() => {
      asked = [];
      globals[CONTEXT] = {
        env: {
          BROWSE_INDEX_MANIFEST_ONLY: "1",
          SITE_ORIGIN: "https://gitdiagram.com",
          WORKER_SELF_REFERENCE: {
            fetch: async (request: Request) => {
              asked.push(request);
              return Response.json(localAnswer);
            },
          },
        },
        ctx: { waitUntil: () => undefined },
      };
    });

    afterEach(() => {
      delete globals[CONTEXT];
    });

    it("asks the local copy for a page its manifest lacks, and never reads the whole index", async () => {
      // A manifest written before it carried the Relevance list.
      mocks.readRecentBrowseIndex.mockResolvedValue({
        entries: oldEntries,
        total: 300_000,
      });
      const data = await import("~/server/browse-index-cache");

      const result = await data.getCachedBrowsePage({ rotation: "490000" });
      expect(result).toEqual(localAnswer);
      expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
      expect(asked).toHaveLength(1);
      const url = new URL(asked[0]!.url);
      expect(url.pathname).toBe("/api/browse-index");
      expect(asked[0]!.headers.get(RUN_LOCAL_HEADER)).toBe("1");

      // A search reads the whole index: on the local copy, never here.
      await data.getCachedBrowsePage({ q: "react" });
      expect(new URL(asked[1]!.url).searchParams.get("q")).toBe("react");
      await expect(data.getCachedBrowseIndex()).rejects.toThrow();
      expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
    });

    it("answers searches itself from the compact copy, once storage has one", async () => {
      mocks.readRecentBrowseIndex.mockResolvedValue({
        entries: oldEntries,
        total: 300_000,
      });
      mocks.browseIndexHasCompactCopy.mockReturnValue(true);
      // Stands in for the compact copy: an empty one answers an empty page.
      mocks.readBrowseIndex.mockResolvedValue({
        compact: true,
      } as unknown as never);
      const data = await import("~/server/browse-index-cache");
      await data.getCachedBrowsePage({ q: "react" }).catch(() => undefined);
      expect(mocks.readBrowseIndex).toHaveBeenCalled();
      expect(asked).toHaveLength(0);
      mocks.browseIndexHasCompactCopy.mockReturnValue(false);
    });

    it("still answers what the manifest holds itself", async () => {
      const recentEntries = Array.from({ length: 20 }, (_, index) => ({
        username: "recent",
        repo: `repo-${index}`,
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: index,
      }));
      mocks.readRecentBrowseIndex.mockResolvedValue({
        entries: recentEntries,
        total: 20,
      });
      const data = await import("~/server/browse-index-cache");
      await expect(
        data.getCachedBrowsePage({ sort: "recent_desc" }),
      ).resolves.toMatchObject({ items: recentEntries });
      expect(asked).toHaveLength(0);
    });

    it("logs and answers nothing when the local copy cannot answer", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.readRecentBrowseIndex.mockResolvedValue(null);
      (
        globals[CONTEXT] as { env: Record<string, unknown> }
      ).env.WORKER_SELF_REFERENCE = {
        fetch: async () => new Response(null, { status: 503 }),
      };
      const data = await import("~/server/browse-index-cache");
      await expect(data.getCachedBrowsePage({})).resolves.toBeNull();
      expect(mocks.readBrowseIndex).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('"event":"browse.local_page_failed"'),
      );
      errorSpy.mockRestore();
    });
  });
});
