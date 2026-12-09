import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCachedRecentBrowseIndex: vi.fn(),
  getVideoPage: vi.fn(),
  isVideoExplainerEnabled: vi.fn(),
}));

vi.mock("~/server/browse-index-cache", () => ({
  getCachedRecentBrowseIndex: mocks.getCachedRecentBrowseIndex,
}));
vi.mock("~/server/explainer/catalog", () => ({
  getVideoPage: mocks.getVideoPage,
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
    mocks.getVideoPage.mockResolvedValue({ total: 42, cards: [] });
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
    expect(mocks.getVideoPage).not.toHaveBeenCalled();
  });

  it("warms the tiny browse manifest and /videos catalog in parallel", async () => {
    const response = await GET(
      new Request("https://gitdiagram.com/api/internal/warm", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      browse_total: 282_441,
      browse_has_relevant: true,
      browse_has_starred: true,
      video_total: 42,
    });
    expect(mocks.getCachedRecentBrowseIndex).toHaveBeenCalledOnce();
    expect(mocks.getVideoPage).toHaveBeenCalledWith({ page: 1 });
  });
});
