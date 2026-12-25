// @vitest-environment node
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
  looksLikeCollection,
  RELEVANCE_COLLECTION_PENALTY,
  RELEVANCE_ROTATION_MS,
  RELEVANCE_ROTATION_POOL,
  relevanceRotation,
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
  it.each([
    "ssh://git@ssh.github.com:443/vercel/next.js.git",
    "git@github.com:vercel/next.js.git",
    "https://github.com/vercel/next.js",
    "https://github.com/Vercel/Next.js/tree/canary/packages?tab=readme#top",
  ])("searches by the repository name in %s", (q) => {
    const result = getBrowsePageFromPreparedIndex(prepareBrowseIndex(entries), {
      q,
    });
    expect(result.items.map((entry) => entry.repo)).toEqual(["next.js"]);
  });

  it("keeps the original remote for the missing diagram link", () => {
    const q = "ssh://git@ssh.github.com:443/acme/rocket.git.git";
    const result = getBrowsePageFromPreparedIndex(prepareBrowseIndex(entries), {
      q,
    });
    expect(result.total).toBe(0);
    expect(result.q).toBe(q);
  });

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

  it("matches full sort parity on large indexes (> 4,000 entries) across sorts, searches, filters, and deep pages", () => {
    const large: BrowseIndexEntry[] = Array.from({ length: 4_500 }, (_, i) => ({
      username: i % 17 === 0 ? "vercel" : `owner${i % 31}`,
      repo: i % 23 === 0 ? `react-app-${i}` : `project-${i}`,
      lastSuccessfulAt: new Date(
        Date.UTC(2026, 0, 1) + ((i * 7919) % 500) * 3_600_000,
      ).toISOString(),
      stargazerCount: i % 13 === 0 ? null : (i * 104_729) % 50_000,
    }));

    const prepared = prepareBrowseIndex(large, "recent_desc");

    // Reference order via direct full sort on a small copy helper
    const reference = (
      query: Parameters<typeof getBrowsePageFromPreparedIndex>[1],
    ) => {
      const normalized = normalizeBrowseQuery(query);
      const q = normalized.q.toLowerCase();
      const filtered = large.filter((e) => {
        const key = `${e.username}/${e.repo}`.toLowerCase();
        return (
          (!q || key.includes(q)) &&
          (normalized.minStars === 0 ||
            (e.stargazerCount ?? -1) >= normalized.minStars)
        );
      });
      filtered.sort((a, b) => {
        let diff = 0;
        if (normalized.sort === "relevance") {
          diff =
            browseRelevance(b.stargazerCount, Date.parse(b.lastSuccessfulAt)) -
            browseRelevance(a.stargazerCount, Date.parse(a.lastSuccessfulAt));
        } else if (normalized.sort === "stars_desc") {
          if (a.stargazerCount === null && b.stargazerCount === null) diff = 0;
          else if (a.stargazerCount === null) diff = 1;
          else if (b.stargazerCount === null) diff = -1;
          else diff = b.stargazerCount - a.stargazerCount;
        } else if (normalized.sort === "recent_asc") {
          diff =
            Date.parse(a.lastSuccessfulAt) - Date.parse(b.lastSuccessfulAt);
        } else {
          diff =
            Date.parse(b.lastSuccessfulAt) - Date.parse(a.lastSuccessfulAt);
        }
        return (
          diff ||
          `${a.username}/${a.repo}`.localeCompare(`${b.username}/${b.repo}`)
        );
      });
      const start = (normalized.page - 1) * 20;
      return {
        total: filtered.length,
        items: filtered.slice(start, start + 20),
      };
    };

    for (const query of [
      { sort: "relevance", page: 1 },
      { sort: "relevance", page: 5 },
      { sort: "stars_desc", page: 1 },
      { sort: "stars_desc", page: 51 },
      { q: "react", sort: "relevance" },
      { q: "vercel/", sort: "stars_desc", minStars: 1000 },
      { minStars: 1000, sort: "relevance", page: 2 },
      { q: "a", sort: "recent_asc", page: 1 },
    ]) {
      const actual = getBrowsePageFromPreparedIndex(prepared, query);
      const expected = reference(query);
      expect(actual.total).toBe(expected.total);
      expect(actual.items).toEqual(expected.items);
    }
  });

  it("does not retain search haystacks or score arrays on PreparedBrowseIndex during large newest-first searches", () => {
    const large: BrowseIndexEntry[] = Array.from({ length: 4_500 }, (_, i) => ({
      username: `owner${i % 20}`,
      repo: i % 50 === 0 ? `react-${i}` : `repo-${i}`,
      lastSuccessfulAt: new Date(
        Date.UTC(2026, 0, 1) + (4_500 - i) * 1_000,
      ).toISOString(),
      stargazerCount: i,
    }));

    const prepared = prepareBrowseIndex(large, "recent_desc");
    const page = getBrowsePageFromPreparedIndex(prepared, {
      q: "react",
      sort: "recent_desc",
    });

    expect(page.total).toBe(90);
    // No extra packed search haystack or retained Float64Array properties exist on the index.
    expect(Object.keys(prepared).sort()).toEqual([
      "preparedEntries",
      "sortedEntries",
    ]);
    expect(prepared.sortedEntries.size).toBe(1);
    expect(Object.keys(prepared.preparedEntries[0]!).sort()).toEqual([
      "entry",
      "lastSuccessfulAtTimestamp",
      "repoKey",
    ]);
  });

  it("does not match a newline query across adjacent repository names", () => {
    const large: BrowseIndexEntry[] = Array.from({ length: 4_100 }, (_, i) => ({
      username: i === 10 ? "owner" : i === 11 ? "bar" : `u${i}`,
      repo: i === 10 ? "foo" : i === 11 ? "baz" : `r${i}`,
      lastSuccessfulAt: new Date(
        Date.UTC(2026, 0, 1) + (4_100 - i) * 1_000,
      ).toISOString(),
      stargazerCount: 10,
    }));

    const prepared = prepareBrowseIndex(large, "recent_desc");
    const crossMatch = getBrowsePageFromPreparedIndex(prepared, {
      q: "foo\nbar",
      sort: "recent_desc",
    });

    expect(crossMatch.total).toBe(0);
    expect(crossMatch.items).toEqual([]);
  });

  it("preserves supplied newest-first tie order on narrow searches over large indexes", () => {
    const tiedAt = "2026-09-24T12:00:00.000Z";
    const large: BrowseIndexEntry[] = Array.from({ length: 4_200 }, (_, i) => ({
      username: `u${i}`,
      repo: `other-${i}`,
      lastSuccessfulAt: new Date(
        Date.UTC(2026, 0, 1) + (4_200 - i) * 1_000,
      ).toISOString(),
      stargazerCount: 1,
    }));
    // Insert three equal-timestamp entries in deliberate non-alphabetical supplied order.
    large.splice(
      5,
      0,
      {
        username: "zeta",
        repo: "needle-one",
        lastSuccessfulAt: tiedAt,
        stargazerCount: 5,
      },
      {
        username: "alpha",
        repo: "needle-two",
        lastSuccessfulAt: tiedAt,
        stargazerCount: 5,
      },
      {
        username: "middle",
        repo: "needle-three",
        lastSuccessfulAt: tiedAt,
        stargazerCount: 5,
      },
    );

    const prepared = prepareBrowseIndex(large, "recent_desc");
    const narrow = getBrowsePageFromPreparedIndex(prepared, {
      q: "needle",
      sort: "recent_desc",
    });

    expect(
      narrow.items.map((entry) => `${entry.username}/${entry.repo}`),
    ).toEqual(["zeta/needle-one", "alpha/needle-two", "middle/needle-three"]);
  });

  it("matches Date.parse identically for valid, leap-year, ancient, and malformed timestamps", () => {
    const timestamps = [
      // Standard valid 24-char and 20-char ISO-8601 UTC
      "2026-03-29T12:34:56.789Z",
      "2026-03-29T12:34:56Z",
      "2024-02-29T23:59:59.999Z", // leap day
      "2000-02-29T00:00:00.000Z", // 400-year leap day
      // Year < 100 (Date.UTC adds 1900, Date.parse does not)
      "0050-01-01T00:00:00Z",
      // Malformed / overflowing calendar values that Date.UTC would silently roll over
      "2026-13-01T00:00:00Z",
      "2026-00-01T00:00:00Z",
      "2026-01-00T00:00:00Z",
      "2026-02-29T00:00:00Z", // non-leap year
      "2026-02-30T00:00:00.000Z",
      "2026-04-31T00:00:00Z",
      "1900-02-29T00:00:00Z", // century non-leap year
      "2026-01-01T24:00:00Z",
      "2026-01-01T25:00:00Z",
      "2026-01-01T00:60:00Z",
      "2026-01-01T00:00:60Z",
      "2026-1a-01T00:00:00Z",
      "2026-01-01T00:00:00x00Z",
      "not-a-date",
    ];
    const testEntries: BrowseIndexEntry[] = timestamps.map((ts, i) => ({
      username: "o",
      repo: `r-${i}`,
      lastSuccessfulAt: ts,
      stargazerCount: 0,
    }));

    const prepared = prepareBrowseIndex(testEntries);
    for (let i = 0; i < timestamps.length; i++) {
      const actual = prepared.preparedEntries[i]!.lastSuccessfulAtTimestamp;
      const expected = Date.parse(timestamps[i]!);
      expect(Object.is(actual, expected)).toBe(true);
    }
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
    language: "Go",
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

  it("tells lists and collections from projects by their name and code", () => {
    const project = { repo: "linux", language: "C" };
    expect(looksLikeCollection(project)).toBe(false);
    expect(looksLikeCollection({ repo: "awesome-go", language: "Go" })).toBe(
      true,
    );
    expect(
      looksLikeCollection({
        repo: "developer-roadmap",
        language: "TypeScript",
      }),
    ).toBe(true);
    expect(
      looksLikeCollection({
        repo: "free-programming-books",
        language: "Python",
      }),
    ).toBe(true);
    expect(looksLikeCollection({ repo: "build-your-own-x" })).toBe(true);
    expect(
      looksLikeCollection({ repo: "anything", language: "Markdown" }),
    ).toBe(true);
    // Whole words only: these are projects.
    expect(looksLikeCollection({ repo: "listmonk", language: "Go" })).toBe(
      false,
    );
    expect(
      looksLikeCollection({ repo: "notesnook", language: "TypeScript" }),
    ).toBe(false);
    expect(
      browseRelevance(1_000, now, project) -
        browseRelevance(1_000, now, { repo: "awesome-c", language: "C" }),
    ).toBeCloseTo(RELEVANCE_COLLECTION_PENALTY, 9);
  });

  it("ranks a list below a project with far fewer stars", () => {
    expect(
      order([
        { ...entry("awesome-everything", 300_000, 0), language: undefined },
        entry("interview-questions", 200_000, 0),
        entry("real-project", 8_000, 0),
      ]),
    ).toEqual(["real-project", "awesome-everything", "interview-questions"]);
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
    const remote = "ssh://git@ssh.github.com:443/facebook/react.git";
    expect(rankByName(byStars, remote, (entry) => entry)[0]).toEqual({
      username: "facebook",
      repo: "react",
    });
  });
});

describe("the hour's draw of the default order", () => {
  // A large index (past the size that switches to top-K selection) of
  // projects with stars from none to 100k (spread like the real index's),
  // diagrammed over the last month.
  // Addresses may only ask for recent hours, so this is the real clock.
  const now = Date.now();
  const hour = relevanceRotation(now);
  const big: BrowseIndexEntry[] = Array.from({ length: 6_000 }, (_, i) => ({
    username: `owner${i % 97}`,
    // Every seventh is a list.
    repo: i % 7 === 0 ? `awesome-${i}` : `project-${i}`,
    lastSuccessfulAt: new Date(
      now - ((i * 7_919_993) % 2_592_000_000),
    ).toISOString(),
    stargazerCount: Math.round(10 ** (5 * ((i * 0.618034) % 1))),
    language: "Rust",
  }));
  const name = (entry: BrowseIndexEntry) => `${entry.username}/${entry.repo}`;
  const pages = (rotation: number | undefined, count: number) => {
    const index = prepareBrowseIndex(big);
    return Array.from({ length: count }, (_, page) =>
      getBrowsePageFromPreparedIndex(index, { page: page + 1, rotation }),
    ).flatMap((result) => result.items.map(name));
  };

  it("picks the plain order's first pool exactly, lists paying their cost", () => {
    const byHand = big
      .map((entry) => ({
        key: name(entry),
        score: browseRelevance(
          entry.stargazerCount,
          Date.parse(entry.lastSuccessfulAt),
          entry,
        ),
      }))
      .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
      .map(({ key }) => key);
    expect(pages(undefined, RELEVANCE_ROTATION_POOL / 20)).toEqual(
      byHand.slice(0, RELEVANCE_ROTATION_POOL),
    );
    expect(
      mostRelevantBrowseEntries(big, RELEVANCE_ROTATION_POOL).map(name),
    ).toEqual(byHand.slice(0, RELEVANCE_ROTATION_POOL));
    expect(
      byHand
        .slice(0, RELEVANCE_ROTATION_POOL)
        .filter((key) => key.includes("/awesome-")).length,
    ).toBeGreaterThan(0);
  });

  it("lasts an hour", () => {
    expect(RELEVANCE_ROTATION_MS).toBe(60 * 60 * 1000);
    const start = hour * RELEVANCE_ROTATION_MS;
    expect(relevanceRotation(start + 59 * 60_000)).toBe(hour);
    expect(relevanceRotation(start + 60 * 60_000)).toBe(hour + 1);
  });

  it("shuffles the first pages each hour and never repeats or skips a listing", () => {
    const pool = RELEVANCE_ROTATION_POOL / 20;
    const plain = pages(undefined, pool + 3);
    const drawn = pages(hour, pool + 3);
    const hourBefore = pages(hour - 1, pool + 3);

    expect(drawn.slice(0, 20)).not.toEqual(plain.slice(0, 20));
    expect(hourBefore.slice(0, 20)).not.toEqual(drawn.slice(0, 20));
    // The same listings across the pool, and the plain order after it.
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(new Set(drawn.slice(0, RELEVANCE_ROTATION_POOL))).toEqual(
      new Set(plain.slice(0, RELEVANCE_ROTATION_POOL)),
    );
    expect(drawn.slice(RELEVANCE_ROTATION_POOL)).toEqual(
      plain.slice(RELEVANCE_ROTATION_POOL),
    );
    // The same draw for every reader of the hour.
    expect(pages(hour, 2)).toEqual(drawn.slice(0, 40));
  });

  it("favours the best known and freshest, but not the same few", () => {
    const plain = pages(undefined, 50);
    const rank = new Map(plain.map((key, index) => [key, index]));
    const firsts = Array.from({ length: 24 }, (_, h) =>
      pages(hour - h, 1),
    ).flat();
    const ranks = firsts.map((key) => rank.get(key)!).sort((a, b) => a - b);
    // A blind shuffle of the pool would put the median near 500.
    expect(ranks[ranks.length / 2]).toBeLessThan(RELEVANCE_ROTATION_POOL / 2.5);
    // A day's first pages show several pages' worth of listings.
    expect(new Set(firsts).size).toBeGreaterThan(60);
  });

  it("draws the same order from the manifest's pool as from the whole index", () => {
    const relevant = mostRelevantBrowseEntries(big, RELEVANCE_ROTATION_POOL);
    for (const page of [1, 2, 37, 50]) {
      expect(
        getBrowsePageFromRecentIndex(
          { entries: [], total: big.length, relevant },
          { page, rotation: hour },
        )?.items.map(name),
      ).toEqual(
        getBrowsePageFromPreparedIndex(prepareBrowseIndex(big), {
          page,
          rotation: hour,
        }).items.map(name),
      );
    }
    // Without the whole pool the manifest cannot draw it.
    expect(
      getBrowsePageFromRecentIndex(
        { entries: [], total: big.length, relevant: relevant.slice(0, 40) },
        { rotation: hour },
      ),
    ).toBeNull();
  });

  it("draws the star-filtered list too, but never a search", () => {
    const index = prepareBrowseIndex(big);
    const filtered = (rotation?: number) =>
      getBrowsePageFromPreparedIndex(index, { minStars: 1000, rotation }).items;
    expect(filtered(hour)).not.toEqual(filtered());
    const search = getBrowsePageFromPreparedIndex(index, {
      q: "project-1",
      rotation: hour,
    });
    expect(search.rotation).toBeUndefined();
    expect(search.items).toEqual(
      getBrowsePageFromPreparedIndex(index, { q: "project-1" }).items,
    );
  });

  it("takes only a recent hour from an address", () => {
    const asked = (rotation: string | number | null) =>
      normalizeBrowseQuery({ rotation }, now).rotation;
    expect(asked(hour)).toBe(hour);
    expect(asked(String(hour - 3))).toBe(hour - 3);
    expect(asked(hour - 1000)).toBe(hour);
    expect(asked(hour + 50)).toBe(hour);
    expect(asked("soon")).toBe(hour);
    expect(asked(null)).toBeNull();
    expect(
      normalizeBrowseQuery({ rotation: hour, sort: "stars" }, now),
    ).toMatchObject({ rotation: null });
  });
});
