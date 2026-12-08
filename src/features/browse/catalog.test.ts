import { describe, expect, it } from "vitest";

import {
  DEFAULT_BROWSE_SORT,
  pickedBrowseSort,
  getBrowsePageFromPreparedIndex,
  rankByName,
  getBrowsePageFromRecentIndex,
  mostStarredBrowseEntries,
  normalizeBrowseQuery,
  prepareBrowseIndex,
  type BrowseIndexEntry,
} from "~/features/browse/catalog";

const entries: BrowseIndexEntry[] = [
  {
    username: "vercel",
    repo: "swr",
    lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
    stargazerCount: 32_000,
  },
  {
    username: "acme",
    repo: "demo",
    lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
    stargazerCount: null,
  },
  {
    username: "vercel",
    repo: "next.js",
    lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
    stargazerCount: 130_000,
  },
];

describe("prepared browse index", () => {
  it("preserves exact substring search, filtering, and ordering", () => {
    const index = prepareBrowseIndex(entries);

    const stars = getBrowsePageFromPreparedIndex(index, {
      sort: "stars_desc",
    });
    const filtered = getBrowsePageFromPreparedIndex(index, {
      q: "VERCEL/",
      minStars: 1000,
      sort: "recent_asc",
    });

    expect(stars.items.map((entry) => entry.repo)).toEqual([
      "next.js",
      "swr",
      "demo",
    ]);
    expect(filtered.items.map((entry) => entry.repo)).toEqual([
      "swr",
      "next.js",
    ]);
    expect(index.sortedEntries.size).toBe(2);
  });

  it("reuses a prepared sort across repeated queries", () => {
    const index = prepareBrowseIndex(entries);

    getBrowsePageFromPreparedIndex(index, { sort: "name_asc" });
    const preparedNameSort = index.sortedEntries.get("name_asc");
    getBrowsePageFromPreparedIndex(index, {
      q: "vercel",
      sort: "name_asc",
    });

    expect(index.sortedEntries.get("name_asc")).toBe(preparedNameSort);
  });
});

describe("recent browse shard", () => {
  it("serves covered default pages while preserving the full index total", () => {
    const shardEntries = Array.from({ length: 20 }, (_, index) => ({
      ...entries[0]!,
      repo: `repo-${index}`,
    }));
    const result = getBrowsePageFromRecentIndex(
      { entries: shardEntries, total: 81_178 },
      { page: 1, sort: "newest" },
    );

    expect(result).toMatchObject({
      items: shardEntries,
      total: 81_178,
      page: 1,
      totalPages: 4_059,
      sort: "recent_desc",
    });
  });

  it("serves the default most-starred pages from the manifest's own list", () => {
    const starred = mostStarredBrowseEntries(entries, 2);
    expect(starred.map((entry) => entry.repo)).toEqual(["next.js", "swr"]);
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 2, starred }, {}),
    ).toMatchObject({ items: starred, total: 2, sort: "stars_desc" });
    // A manifest written before the list existed: read the whole index.
    expect(getBrowsePageFromRecentIndex({ entries, total: 3 }, {})).toBeNull();
  });

  it("keeps the full order's ties when choosing the most-starred", () => {
    const tied = [
      { ...entries[0]!, repo: "b", stargazerCount: 5 },
      { ...entries[0]!, repo: "a", stargazerCount: 5 },
      { ...entries[0]!, repo: "c", stargazerCount: 9 },
      { ...entries[0]!, repo: "d", stargazerCount: null },
    ];
    expect(
      mostStarredBrowseEntries(tied, 2).map((entry) => entry.repo),
    ).toEqual(
      getBrowsePageFromPreparedIndex(prepareBrowseIndex(tied), {})
        .items.slice(0, 2)
        .map((entry) => entry.repo),
    );
    expect(
      mostStarredBrowseEntries(tied, 9).map((entry) => entry.repo),
    ).toEqual(["c", "a", "b", "d"]);
  });

  it("falls back for uncovered pages, searches, filters, and other sorts", () => {
    expect(
      getBrowsePageFromRecentIndex(
        { entries, total: 81_178 },
        { page: 2, sort: "recent_desc" },
      ),
    ).toBeNull();
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 3 }, { q: "vercel" }),
    ).toBeNull();
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 3 }, { minStars: 100 }),
    ).toBeNull();
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 3 }, { sort: "name_asc" }),
    ).toBeNull();
  });
});

describe("search order", () => {
  it("lists the most-starred first unless an order is picked", () => {
    expect(DEFAULT_BROWSE_SORT).toBe("stars_desc");
    expect(normalizeBrowseQuery({}).sort).toBe("stars_desc");
    expect(normalizeBrowseQuery({ sort: "bogus" }).sort).toBe("stars_desc");
    expect(normalizeBrowseQuery({ sort: "recent_desc" }).sort).toBe(
      "recent_desc",
    );
  });

  it("reads the short names a shared address may use", () => {
    expect(pickedBrowseSort("newest")).toBe("recent_desc");
    expect(pickedBrowseSort("Newest")).toBe("recent_desc");
    expect(pickedBrowseSort("stars")).toBe("stars_desc");
    expect(pickedBrowseSort("name_asc")).toBe("name_asc");
    expect(pickedBrowseSort("bogus")).toBeNull();
    expect(pickedBrowseSort(null)).toBeNull();
  });

  it("puts exact and then leading name matches first, keeping star order", () => {
    const byStars = [
      { username: "facebook", repo: "react-native" },
      { username: "react", repo: "react" },
      { username: "preactjs", repo: "preact" },
      { username: "facebook", repo: "react" },
      { username: "reactjs", repo: "docs" },
    ];
    expect(
      rankByName(byStars, "React", (entry) => entry).map(
        (entry) => `${entry.username}/${entry.repo}`,
      ),
    ).toEqual([
      "react/react",
      "facebook/react",
      "facebook/react-native",
      "reactjs/docs",
      "preactjs/preact",
    ]);
    expect(rankByName(byStars, "facebook/react", (entry) => entry)[0]).toEqual({
      username: "facebook",
      repo: "react",
    });
  });
});
