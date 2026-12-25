// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  getBrowsePageFromPreparedIndex,
  prepareBrowseIndex,
  toRepoKey,
  relevanceRotation,
  type BrowseIndexEntry,
  type BrowseQuery,
} from "./catalog";
import {
  browseIndexListing,
  buildCompactBrowseIndex,
  compactEntries,
  compactTopEntries,
  encodeCompactBrowseIndex,
  freeCompactBrowseIndex,
  getBrowsePageFromCompactIndex,
  gzipCompactBrowseIndex,
  readCompactBrowseIndex,
  type CompactBrowseIndex,
} from "./compact-index";

/** A seeded index shaped like the real one, with every awkward case in it. */
function makeEntries(count: number, seed = 1): BrowseIndexEntry[] {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const pick = <T>(items: readonly T[]) =>
    items[Math.floor(random() * items.length)]!;
  const owners = ["acme", "facebook", "a-b", "x_y", "vercel", "zed.dev", "e"];
  const repos = [
    "react",
    "awesome-go",
    "next.js",
    "demo",
    "r",
    "interview-questions",
    "notes",
    "linux",
  ];
  const languages = [undefined, "Go", "TypeScript", "Markdown", "C++"];
  const start = Date.UTC(2026, 0, 1);
  const entries: BrowseIndexEntry[] = [];
  for (let i = 0; i < count; i++) {
    // Many share a timestamp or a star count, so ties go by name.
    const timestamp = start + Math.floor(random() * 500) * 3_600_000;
    const microseconds = random() < 0.05;
    const entry: BrowseIndexEntry = {
      username: `${pick(owners)}${Math.floor(random() * 40)}`,
      repo: `${pick(repos)}-${i}`,
      lastSuccessfulAt: microseconds
        ? new Date(timestamp).toISOString().replace("Z", "123+00:00")
        : new Date(timestamp).toISOString(),
      stargazerCount:
        random() < 0.03
          ? null
          : pick([0, 1, 1, 5, 10, 99, 100, 1000, 25_000, 500_000]),
    };
    const language = pick(languages);
    if (language) entry.language = language;
    if (random() < 0.05) entry.renamed = true;
    entries.push(entry);
  }
  // Stored newest first, ties by name, as the index keeps them.
  entries.sort(
    (left, right) =>
      Date.parse(right.lastSuccessfulAt) - Date.parse(left.lastSuccessfulAt) ||
      `${left.username}/${left.repo}`.localeCompare(
        `${right.username}/${right.repo}`,
      ),
  );
  // One the columns cannot give back as it is: kept whole.
  entries.push({
    username: "Upper",
    repo: "Case",
    lastSuccessfulAt: "2025-01-01T00:00:00.000Z",
    stargazerCount: 3,
  });
  return entries;
}

const now = relevanceRotation();
const QUERIES: BrowseQuery[] = [];
for (const sort of [
  null,
  "relevance",
  "recent_desc",
  "recent_asc",
  "stars_desc",
  "stars_asc",
  "name_asc",
  "newest",
  "nonsense",
]) {
  for (const q of ["", "react", "A", "facebook1/", "/r", "-1", "x\ny", "zzz"]) {
    for (const minStars of [0, 10, 1000]) {
      for (const page of [1, 2, 51, 1_000_000]) {
        for (const rotation of [undefined, now, now - 2]) {
          QUERIES.push({ sort, q, minStars, page, rotation });
        }
      }
    }
  }
}

function expectSamePages(
  entries: BrowseIndexEntry[],
  index: CompactBrowseIndex,
  queries = QUERIES,
) {
  const prepared = prepareBrowseIndex(entries, "recent_desc");
  for (const query of queries) {
    expect(
      JSON.stringify(getBrowsePageFromCompactIndex(index, query)),
      JSON.stringify(query),
    ).toBe(JSON.stringify(getBrowsePageFromPreparedIndex(prepared, query)));
  }
}

async function roundTrip(index: CompactBrowseIndex) {
  const gzipped = await gzipCompactBrowseIndex(index);
  return readCompactBrowseIndex(
    new Blob([gzipped]).stream() as ReadableStream<Uint8Array<ArrayBuffer>>,
  );
}

describe("compact browse index", () => {
  it("lists exactly the pages the prepared entries list, small and large", () => {
    for (const count of [0, 1, 60, 4_500]) {
      const entries = makeEntries(count, count + 7);
      expectSamePages(entries, buildCompactBrowseIndex(entries, "g"));
    }
  });

  it("gives every entry back exactly as stored, odd ones included", () => {
    const entries = [
      ...makeEntries(500),
      {
        username: "odd",
        repo: "time",
        lastSuccessfulAt: "not a date",
        stargazerCount: 4,
      },
      {
        username: "slash/in",
        repo: "name",
        lastSuccessfulAt: "2025-01-01T00:00:00Z",
        stargazerCount: null,
        renamed: true as const,
      },
    ];
    const index = buildCompactBrowseIndex(entries, "g");
    expect(index.exceptions.size).toBeGreaterThan(2);
    expect(JSON.stringify(compactEntries(index))).toBe(JSON.stringify(entries));
  });

  it("finds a repository by its pasted GitHub link", () => {
    const index = buildCompactBrowseIndex(makeEntries(60), "g");
    const page = getBrowsePageFromCompactIndex(index, {
      q: "https://github.com/upper/case/issues",
    });
    expect(page.items.map(({ repo }) => repo)).toEqual(["Case"]);
  });

  it("keeps the manifest's first pages of Most stars and Relevance", () => {
    const entries = makeEntries(4_500);
    const index = buildCompactBrowseIndex(entries, "g");
    const prepared = prepareBrowseIndex(entries, "recent_desc");
    for (const sort of ["stars_desc", "relevance"] as const) {
      expect(compactTopEntries(index, sort, 1_000)).toEqual(
        getBrowsePageFromPreparedIndex(prepared, { sort }, 1_000).items,
      );
    }
  });

  // 20k names: seconds when the whole suite runs at once.
  it(
    "reads back what it stores, names over several runs",
    { timeout: 20_000 },
    async () => {
      // 20k names of ~20 characters: more than one run of names.
      const entries = makeEntries(20_000, 3);
      const built = buildCompactBrowseIndex(entries, "generation-1");
      expect(built.names.length).toBeGreaterThan(1);
      const read = await roundTrip(built);

      expect(read.generation).toBe("generation-1");
      expect(read.count).toBe(built.count);
      expect(read.names).toEqual(built.names);
      expect(read.runStarts).toEqual(built.runStarts);
      expect(read.offsets).toEqual(built.offsets);
      expect(read.timestamps).toEqual(built.timestamps);
      expect(read.stars).toEqual(built.stars);
      expect(read.flags).toEqual(built.flags);
      expect(read.languages).toEqual(built.languages);
      expect(read.orders).toEqual(built.orders);
      expect(read.exceptions).toEqual(built.exceptions);
      expect(compactEntries(read)).toEqual(entries);
      expectSamePages(
        entries,
        read,
        QUERIES.filter(
          (query) =>
            query.page === 1 &&
            query.minStars === 0 &&
            query.rotation !== now - 2,
        ),
      );
    },
  );

  it(
    "lists the same pages with everything kept as bytes",
    { timeout: 20_000 },
    async () => {
      const entries = makeEntries(30_000, 5);
      // One run has names that are not ASCII: it is made into a string.
      entries[29_000] = { ...entries[29_000]!, repo: "caf\u00e9-aab-\u6f22" };
      // Kept whole, with what could be taken for the end of an entry.
      entries[77] = {
        ...entries[77]!,
        language: '"exceptions":[ }],[ \\',
        lastSuccessfulAt: '}"\\',
      };
      const built = buildCompactBrowseIndex(entries, "g");
      const gzipped = await gzipCompactBrowseIndex(built);
      const read = await readCompactBrowseIndex(new Blob([gzipped]).stream(), {
        asBytes: true,
      });
      const kinds = read.names.map((run) => typeof run);
      expect(new Set(kinds)).toEqual(new Set(["object", "string"]));

      const needles = [
        "aab",
        "ab-",
        "aa",
        "o-",
        "caf\u00e9",
        "\u6f22",
        "\ud800",
      ];
      for (let i = 0; i < 300; i++) {
        const { username, repo } = entries[(i * 97) % entries.length]!;
        const name = `${username}/${repo}`;
        needles.push(name.slice(i % 7, (i % 7) + 1 + (i % 11)));
      }
      for (const q of needles)
        for (const query of [{ q }, { q, sort: "name", page: 3 }])
          expect(
            JSON.stringify(getBrowsePageFromCompactIndex(read, query)),
            q,
          ).toBe(JSON.stringify(getBrowsePageFromCompactIndex(built, query)));
      expect(JSON.stringify(compactEntries(read))).toBe(
        JSON.stringify(entries),
      );
      expect(await gzipCompactBrowseIndex(read)).toEqual(gzipped);

      freeCompactBrowseIndex(read);
      expect(read.stars).toHaveLength(0);
      expect(
        read.names.filter((run) => run.length && typeof run !== "string"),
      ).toEqual([]);
    },
  );

  it("finds a name in every run, and never across two names", async () => {
    const entries = makeEntries(20_000, 5);
    const index = await roundTrip(buildCompactBrowseIndex(entries, "g"));
    const last = entries.at(-3)!;
    const page = getBrowsePageFromCompactIndex(index, {
      q: `${last.username}/${last.repo}`,
    });
    expect(page.items).toContainEqual(last);
    // "…-1\n" then the next name: no name holds a line break.
    expect(
      getBrowsePageFromCompactIndex(index, { q: "1\nfacebook" }).total,
    ).toBe(0);
  });

  it("refuses a stream that is cut short or is not one", async () => {
    const index = buildCompactBrowseIndex(makeEntries(200), "g");
    const gzipped = await gzipCompactBrowseIndex(index);
    const cut = new Blob([
      await new Response(
        new Blob([gzipped])
          .stream()
          .pipeThrough(new DecompressionStream("gzip")),
      )
        .arrayBuffer()
        .then((bytes) => bytes.slice(0, bytes.byteLength - 10)),
    ])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    await expect(
      readCompactBrowseIndex(cut as ReadableStream<Uint8Array<ArrayBuffer>>),
    ).rejects.toThrow("truncated");

    const notOne = new Blob(["{}"])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    await expect(
      readCompactBrowseIndex(notOne as ReadableStream<Uint8Array<ArrayBuffer>>),
    ).rejects.toThrow(/truncated|known version/);
  });

  it("stores the columns a piece at a time", () => {
    const index = buildCompactBrowseIndex(makeEntries(12_000), "g");
    let largest = 0;
    for (const piece of encodeCompactBrowseIndex(index)) {
      largest = Math.max(largest, piece.byteLength);
    }
    expect(largest).toBeLessThanOrEqual(1 << 20);
  });

  it("walks entries and columns alike for the sitemap", () => {
    const entries = makeEntries(300);
    const listings = [
      browseIndexListing(entries),
      browseIndexListing(buildCompactBrowseIndex(entries, "g")),
    ];
    for (const listing of listings) {
      expect(listing.count).toBe(entries.length);
      entries.forEach((entry, position) => {
        expect(listing.entryAt(position)).toEqual(entry);
        expect(listing.nameAt(position)).toMatchObject({
          username: entry.username,
          repo: entry.repo,
        });
        expect(listing.timestampAt(position)).toEqual(
          Date.parse(entry.lastSuccessfulAt),
        );
      });
      const extra = new Set(entries.slice(0, 12).map(toRepoKey));
      expect(listing.entriesWithStars(1_000, extra)).toEqual(
        entries.filter(
          (entry) =>
            (entry.stargazerCount ?? -1) >= 1_000 ||
            extra.has(toRepoKey(entry)),
        ),
      );
      expect(listing.entriesWithStars(1_000)).toEqual(
        entries.filter((entry) => (entry.stargazerCount ?? -1) >= 1_000),
      );
    }
  });
});
