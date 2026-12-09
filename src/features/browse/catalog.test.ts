import { describe, expect, it } from "vitest";

import {
  DEFAULT_BROWSE_SORT,
  pickedBrowseSort,
  getBrowsePageFromPreparedIndex,
  rankByName,
  getBrowsePageFromRecentIndex,
  mostStarredBrowseEntries,
  mostRelevantBrowseEntries,
  browseRelevance,
  RELEVANCE_DECADE_MS,
  RELEVANCE_PAST_KNEE,
  RELEVANCE_STAR_KNEE,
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

  it("serves the most-starred pages from the manifest's own list", () => {
    const starred = mostStarredBrowseEntries(entries, 2);
    expect(starred.map((entry) => entry.repo)).toEqual(["next.js", "swr"]);
    const stars = { sort: "stars_desc" };
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 2, starred }, stars),
    ).toMatchObject({ items: starred, total: 2, sort: "stars_desc" });
    // A manifest written before the list existed: read the whole index.
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 3 }, stars),
    ).toBeNull();
  });

  it("serves the default pages from the manifest's relevance list", () => {
    const relevant = mostRelevantBrowseEntries(entries, 2);
    expect(relevant.map((entry) => entry.repo)).toEqual(["next.js", "swr"]);
    expect(
      getBrowsePageFromRecentIndex({ entries, total: 2, relevant }, {}),
    ).toMatchObject({ items: relevant, total: 2, sort: "relevance" });
    expect(getBrowsePageFromRecentIndex({ entries, total: 3 }, {})).toBeNull();
  });

  it("chooses the same first entries as sorting the whole index", () => {
    const many = Array.from({ length: 200 }, (_, index) => ({
      username: `owner${index % 7}`,
      repo: `repo${index}`,
      lastSuccessfulAt: new Date(
        Date.UTC(2026, 0, 1) + ((index * 7919) % 400) * 86_400_000,
      ).toISOString(),
      stargazerCount: index % 11 === 0 ? null : (index * 104_729) % 90_000,
    }));
    const index = prepareBrowseIndex(many);
    for (const sort of ["relevance", "stars_desc"] as const) {
      const whole = getBrowsePageFromPreparedIndex(index, { sort }, 200).items;
      const top =
        sort === "relevance"
          ? mostRelevantBrowseEntries(many, 30)
          : mostStarredBrowseEntries(many, 30);
      expect(top).toEqual(whole.slice(0, 30));
    }
  });

  it("keeps the full order's ties when choosing the most-starred", () => {
    const starsOrder = { sort: "stars_desc" };
    const tied = [
      { ...entries[0]!, repo: "b", stargazerCount: 5 },
      { ...entries[0]!, repo: "a", stargazerCount: 5 },
      { ...entries[0]!, repo: "c", stargazerCount: 9 },
      { ...entries[0]!, repo: "d", stargazerCount: null },
    ];
    expect(
      mostStarredBrowseEntries(tied, 2).map((entry) => entry.repo),
    ).toEqual(
      getBrowsePageFromPreparedIndex(prepareBrowseIndex(tied), starsOrder)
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

describe("relevance", () => {
  const day = 86_400_000;
  const now = Date.UTC(2026, 11, 8);
  const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
  const entry = (
    repo: string,
    stargazerCount: number | null,
    daysAgo: number,
  ): BrowseIndexEntry => ({
    username: "o",
    repo,
    stargazerCount,
    lastSuccessfulAt: at(daysAgo),
  });
  const order = (list: BrowseIndexEntry[]) =>
    getBrowsePageFromPreparedIndex(prepareBrowseIndex(list), {}).items.map(
      (item) => item.repo,
    );

  it("puts well-known projects diagrammed lately first", () => {
    expect(
      order([
        entry("ancient-giant", 400_000, 365),
        entry("small-today", 40, 0),
        entry("giant-this-hour", 300_000, 0.04),
        entry("known-this-hour", 20_000, 0.01),
        entry("giant-yesterday", 300_000, 1),
        entry("famous-last-month", 200_000, 30),
      ]),
    ).toEqual([
      "giant-this-hour",
      // Past 10k stars, stars barely count: fifteen times the stars is
      // worth about four hours, and a day costs the giant a tenfold.
      "known-this-hour",
      "giant-yesterday",
      "small-today",
      "famous-last-month",
      "ancient-giant",
    ]);
  });

  it("barely counts stars past the knee", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    const tenfold = (from: number) =>
      browseRelevance(from * 10, now) - browseRelevance(from, now);
    expect(tenfold(10_000)).toBeCloseTo(RELEVANCE_PAST_KNEE, 3);
    expect(tenfold(RELEVANCE_STAR_KNEE / 100)).toBeCloseTo(1, 2);
  });

  it("trades a tenfold of stars for a set stretch of time", () => {
    const decade = RELEVANCE_DECADE_MS;
    expect(browseRelevance(9_999, now) - browseRelevance(999, now)).toBeCloseTo(
      1,
      3,
    );
    expect(
      browseRelevance(1_000, now) - browseRelevance(1_000, now - decade),
    ).toBeCloseTo(1, 9);
    // No stars counts as none; a date that cannot be read counts as oldest.
    expect(browseRelevance(null, now)).toBe(browseRelevance(0, now));
    expect(browseRelevance(5, Number.NaN)).toBeLessThan(
      browseRelevance(5, 0) + 1e-9,
    );
  });

  it("keeps its order as time passes, so it can be worked out ahead", () => {
    const list = [entry("a", 100, 2), entry("b", 5_000, 40), entry("c", 20, 0)];
    const later = list.map((item) => ({
      ...item,
      lastSuccessfulAt: new Date(
        Date.parse(item.lastSuccessfulAt) + 90 * day,
      ).toISOString(),
    }));
    expect(order(later)).toEqual(order(list));
  });
});

describe("search order", () => {
  it("lists by relevance unless an order is picked", () => {
    expect(DEFAULT_BROWSE_SORT).toBe("relevance");
    expect(normalizeBrowseQuery({}).sort).toBe("relevance");
    expect(normalizeBrowseQuery({ sort: "bogus" }).sort).toBe("relevance");
    expect(normalizeBrowseQuery({ sort: "stars_desc" }).sort).toBe(
      "stars_desc",
    );
    expect(normalizeBrowseQuery({ sort: "recent_desc" }).sort).toBe(
      "recent_desc",
    );
  });

  it("reads the short names a shared address may use", () => {
    expect(pickedBrowseSort("newest")).toBe("recent_desc");
    expect(pickedBrowseSort("Newest")).toBe("recent_desc");
    expect(pickedBrowseSort("stars")).toBe("stars_desc");
    expect(pickedBrowseSort("relevance")).toBe("relevance");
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
