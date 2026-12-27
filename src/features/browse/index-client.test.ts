// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearBrowsePageCacheForTest,
  getBrowsePageUrl,
  loadBrowsePage,
  seedBrowsePageCache,
} from "~/features/browse/index-client";
import {
  relevanceRotation,
  type BrowsePageResult,
} from "~/features/browse/catalog";

const result: BrowsePageResult = {
  items: [],
  total: 0,
  page: 1,
  pageSize: 20,
  totalPages: 1,
  sort: "recent_desc",
  q: "vercel",
  minStars: 0,
};

describe("browse page client cache", () => {
  afterEach(() => {
    clearBrowsePageCacheForTest();
    vi.restoreAllMocks();
  });

  it("deduplicates equal in-flight queries while callers cancel independently", async () => {
    let resolveResponse!: (response: Response) => void;
    const responsePromise = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetchSpy = vi.spyOn(global, "fetch").mockReturnValue(responsePromise);
    const firstController = new AbortController();

    const first = loadBrowsePage({ q: "vercel" }, firstController.signal);
    const second = loadBrowsePage({ q: "vercel" });
    firstController.abort();
    resolveResponse(Response.json(result));

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(second).resolves.toEqual(result);
    await expect(loadBrowsePage({ q: "vercel" })).resolves.toEqual(result);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(fetchSpy.mock.calls[0]?.[1]).toEqual({
      credentials: "omit",
      signal: expect.any(AbortSignal),
    });
  });

  it("starts a fresh read when a cancelled search is repeated immediately", async () => {
    const get = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        (_, init) =>
          new Promise((_, reject) => {
            init!.signal!.addEventListener("abort", () =>
              reject(init!.signal!.reason),
            );
          }),
      )
      .mockResolvedValueOnce(Response.json(result));
    const controller = new AbortController();
    const first = loadBrowsePage({ q: "vercel" }, controller.signal);
    controller.abort();
    const again = loadBrowsePage({ q: "vercel" });
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(again).resolves.toEqual(result);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("bounds completed browse query results", async () => {
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async () => Response.json(result));

    for (let index = 0; index <= 100; index += 1) {
      await loadBrowsePage({ q: `repo-${index}` });
    }
    await loadBrowsePage({ q: "repo-0" });

    expect(fetchSpy).toHaveBeenCalledTimes(102);
  });

  it("aborts the underlying request once every waiter cancels", async () => {
    let underlyingSignal: AbortSignal | undefined;
    vi.spyOn(global, "fetch").mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          underlyingSignal = init?.signal as AbortSignal;
          underlyingSignal.addEventListener(
            "abort",
            () =>
              reject(
                new DOMException("The request was aborted.", "AbortError"),
              ),
            { once: true },
          );
        }),
    );
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = loadBrowsePage({ q: "vercel" }, firstController.signal);
    const second = loadBrowsePage({ q: "vercel" }, secondController.signal);
    firstController.abort();
    expect(underlyingSignal?.aborted).toBe(false);
    secondController.abort();

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    expect(underlyingSignal?.aborted).toBe(true);
  });

  it("asks for one hour's draw of the default order while paging", async () => {
    const hour = relevanceRotation();
    // Unsearched Relevance pages name the hour; other orders and searches
    // never do.
    expect(getBrowsePageUrl({})).toBe(`/api/browse-index?rotation=${hour}`);
    expect(getBrowsePageUrl({ sort: "stars_desc" })).toBe(
      "/api/browse-index?sort=stars_desc",
    );
    expect(getBrowsePageUrl({ q: "react" })).toBe("/api/browse-index?q=react");

    // The page the server listed sets the draw the visit keeps.
    seedBrowsePageCache(
      {},
      { ...result, sort: "relevance", q: "", rotation: hour - 1 },
    );
    expect(getBrowsePageUrl({ page: 2 })).toBe(
      `/api/browse-index?page=2&rotation=${hour - 1}`,
    );
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async () => Response.json(result));
    await loadBrowsePage({ page: 3, minStars: 100 });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      `/api/browse-index?minStars=100&page=3&rotation=${hour - 1}`,
    );
  });

  it("refreshes a cached page after its five-minute TTL", async () => {
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async () => Response.json(result));
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);

    await loadBrowsePage({ q: "vercel" });
    await loadBrowsePage({ q: "vercel" });
    expect(fetchSpy).toHaveBeenCalledOnce();

    now.mockReturnValue(5 * 60 * 1_000 + 1_001);
    await loadBrowsePage({ q: "vercel" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
