// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCachedBrowsePage: vi.fn(),
}));

vi.mock("~/server/browse-index-cache", () => ({
  getCachedBrowsePage: mocks.getCachedBrowsePage,
}));

import { GET } from "./route";

describe("GET /api/browse-index", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("ignores visitor-supplied x-gitdiagram-* headers and serves normal 200 JSON", async () => {
    const page = {
      items: [
        {
          username: "vercel",
          repo: "next.js",
          lastSuccessfulAt: "2026-09-24T12:00:00.000Z",
          stargazerCount: 130_000,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      sort: "relevance",
      q: "",
      minStars: 0,
    };
    mocks.getCachedBrowsePage.mockResolvedValue(page);

    const response = await GET(
      new Request("https://gitdiagram.com/api/browse-index", {
        headers: {
          "x-gitdiagram-manifest-only": "1",
          "x-gitdiagram-needs-full-index": "1",
          "x-gitdiagram-custom": "spoof",
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-gitdiagram-needs-full-index")).toBeNull();
    await expect(response.json()).resolves.toEqual(page);
    expect(mocks.getCachedBrowsePage).toHaveBeenCalledWith({
      q: null,
      sort: null,
      minStars: null,
      page: null,
      rotation: null,
    });
  });
});
