// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("~/server/browse-index-cache", () => ({
  getCachedBrowsePage: async () => null,
}));

import { generateMetadata } from "./page";

const metadataFor = (params: Record<string, string>) =>
  generateMetadata({ searchParams: Promise.resolve(params) });

describe("browse metadata", () => {
  it("lets a plain page of the default list be its own canonical", async () => {
    const page = await metadataFor({ page: "3" });
    expect(page.alternates?.canonical).toBe("/browse?page=3");
    expect(page.title).toBe("Browse Diagrams, page 3 | GitDiagram");
    expect((await metadataFor({})).alternates?.canonical).toBe("/browse");
    // The default order named out loud is the same page.
    expect(
      (await metadataFor({ page: "3", sort: "relevance" })).alternates
        ?.canonical,
    ).toBe("/browse?page=3");
  });

  it("points searches, filters and other sorts at /browse", async () => {
    for (const params of [
      { page: "2", q: "react" },
      { page: "2", sort: "recent_desc" },
      { page: "2", sort: "newest" },
      { page: "2", sort: "stars_desc" },
      { page: "2", minStars: "100" },
    ] as Record<string, string>[])
      expect((await metadataFor(params)).alternates?.canonical).toBe("/browse");
  });
});
