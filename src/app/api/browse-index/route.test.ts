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

  it("serves the browse page as 200 JSON", async () => {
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
      new Request("https://gitdiagram.com/api/browse-index"),
    );

    expect(response.status).toBe(200);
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
