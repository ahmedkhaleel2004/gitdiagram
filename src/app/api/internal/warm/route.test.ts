import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getCachedRecentBrowseIndex: vi.fn(),
  warmVideoCatalogFromIndex: vi.fn(),
  isVideoExplainerEnabled: vi.fn(),
}));

vi.mock("~/server/browse-index-cache", () => ({
  getCachedRecentBrowseIndex: mocks.getCachedRecentBrowseIndex,
  warmBrowseSearchIndex: async () => true,
}));
vi.mock("~/server/explainer/catalog", () => ({
  warmVideoCatalogFromIndex: mocks.warmVideoCatalogFromIndex,
}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: mocks.isVideoExplainerEnabled,
}));

import { GET } from "./route";

describe("GET /api/internal/warm", () => {
  const originalSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "test-cron-secret";
    mocks.isVideoExplainerEnabled.mockReturnValue(true);
    mocks.getCachedRecentBrowseIndex.mockResolvedValue({
      total: 282_441,
      entries: [],
      relevant: [{}],
      starred: [{}],
    });
    mocks.warmVideoCatalogFromIndex.mockResolvedValue({
      warmed: true,
      ready: true,
      total: 42,
    });
  });

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  });

  it("rejects unauthorized requests without warming caches", async () => {
    const response = await GET(
      new Request("https://gitdiagram.com/api/internal/warm"),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.getCachedRecentBrowseIndex).not.toHaveBeenCalled();
    expect(mocks.warmVideoCatalogFromIndex).not.toHaveBeenCalled();
  });

  it("warms the tiny browse manifest and Redis video index cheaply in parallel", async () => {
    const response = await GET(
      new Request("https://gitdiagram.com/api/internal/warm", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      browse_ok: true,
      browse_total: 282_441,
      browse_has_relevant: true,
      browse_has_starred: true,
      search_index_loaded: true,
      video_ok: true,
      video_ready: true,
      video_total: 42,
    });
    expect(mocks.getCachedRecentBrowseIndex).toHaveBeenCalledOnce();
    expect(mocks.warmVideoCatalogFromIndex).toHaveBeenCalledOnce();
  });

  it("provides only the first page of public names for the production warmer", async () => {
    mocks.getCachedRecentBrowseIndex.mockResolvedValueOnce({
      entries: Array.from({ length: 25 }, (_, i) => ({
        username: "owner",
        repo: String(i),
        stargazerCount: 10,
      })),
      total: 25,
    });
    const response = await GET(
      new Request("https://gitdiagram.com/api/internal/warm?latest=1", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(mocks.getCachedRecentBrowseIndex).toHaveBeenCalledWith({
      refresh: true,
    });
    const data = (await response.json()) as { recent: unknown[] };
    expect(data.recent).toHaveLength(20);
    expect(data.recent[0]).toEqual({ username: "owner", repo: "0" });
  });

  it("reports ok: false and 503 when video catalog warming fails or is not ready", async () => {
    mocks.warmVideoCatalogFromIndex.mockRejectedValueOnce(
      new Error("Redis unavailable"),
    );
    const failed = await GET(
      new Request("https://gitdiagram.com/api/internal/warm", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(failed.status).toBe(503);
    expect(failed.headers.get("Cache-Control")).toBe("no-store");
    await expect(failed.json()).resolves.toMatchObject({
      ok: false,
      browse_ok: true,
      video_ok: false,
      video_error: "Redis unavailable",
    });

    mocks.warmVideoCatalogFromIndex.mockResolvedValueOnce({
      warmed: false,
      ready: false,
      total: 3,
    });
    const unready = await GET(
      new Request("https://gitdiagram.com/api/internal/warm", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(unready.status).toBe(503);
    await expect(unready.json()).resolves.toMatchObject({
      ok: false,
      browse_ok: true,
      video_ok: false,
      video_ready: false,
      video_total: 3,
    });
  });
});
