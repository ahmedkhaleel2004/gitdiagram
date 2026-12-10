import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/storage/distributed-lock", () => ({
  withDistributedLock: vi.fn(
    async ({ callback }: { callback: () => Promise<unknown> }) => callback(),
  ),
}));

const pendingMocks = vi.hoisted(() => ({
  acknowledgePendingBrowseIndexEntries: vi.fn(),
  enqueuePendingBrowseIndexEntry: vi.fn(),
  readPendingBrowseIndexEntries: vi.fn(),
}));

vi.mock("~/server/storage/browse-index-pending", () => pendingMocks);

const storageMocks = vi.hoisted(() => ({
  deleteObject: vi.fn(),
  getGzipJsonObject: vi.fn(),
  getGzipJsonObjectWithEtag: vi.fn(),
  getJsonObject: vi.fn(),
  getObjectStream: vi.fn(),
  putBinaryObject: vi.fn(),
  putGzipJsonObject: vi.fn(),
}));

vi.mock("~/server/storage/r2", () => storageMocks);

import {
  applyBrowseIndexLanguages,
  BrowseIndexColumnsUnreadableError,
  BrowseIndexNotFoundError,
  drainPendingBrowseIndex,
  getBrowsePage,
  migrateBrowseIndexToAtomicV3,
  readBrowseIndex,
  readBrowseIndexEntries,
  readRecentBrowseIndex,
  upsertBrowseIndexEntry,
  type BrowseIndexEntry,
} from "~/server/storage/browse-diagrams";

const BUCKET = "test-public-bucket";
const LEGACY_KEY = "public/v1/_meta/browse-index.json";
const V2_INDEX_KEY = "public/v2/_meta/browse-index.json.gz";
const V3_MANIFEST_KEY = "public/v3/_meta/browse-index-manifest.json.gz";
const V3_SNAPSHOT_PREFIX = "public/v3/_meta/browse-index-snapshot-";
const V3_COMPACT_PREFIX = "public/v3/_meta/browse-index-compact-";

let gzipObjects: Map<string, unknown>;
let binaryObjects: Map<string, Buffer>;
let jsonObjects: Map<string, unknown>;
let pendingEntries: Array<{
  field: string;
  serialized: string;
  entry: BrowseIndexEntry;
}>;

function seedAtomicIndex(
  entries: BrowseIndexEntry[],
  generation = "existing-generation",
  retainedGenerations = [generation],
) {
  const snapshotKey = `${V3_SNAPSHOT_PREFIX}${generation}.json.gz`;
  for (const retainedGeneration of retainedGenerations) {
    gzipObjects.set(`${V3_SNAPSHOT_PREFIX}${retainedGeneration}.json.gz`, {
      version: 3,
      generation: retainedGeneration,
      updatedAt: "2026-03-29T12:00:00.000Z",
      entries,
    });
  }
  gzipObjects.set(V3_MANIFEST_KEY, {
    version: 3,
    generation,
    updatedAt: "2026-03-29T12:00:00.000Z",
    snapshotKey,
    retainedSnapshotKeys: retainedGenerations.map(
      (retainedGeneration) =>
        `${V3_SNAPSHOT_PREFIX}${retainedGeneration}.json.gz`,
    ),
    total: entries.length,
    entries: entries.slice(0, 2_000),
  });
  return snapshotKey;
}

describe("browse diagram storage", () => {
  beforeEach(() => {
    process.env.R2_PUBLIC_BUCKET = BUCKET;
    vi.clearAllMocks();
    gzipObjects = new Map();
    binaryObjects = new Map();
    jsonObjects = new Map();
    pendingEntries = [];
    pendingMocks.enqueuePendingBrowseIndexEntry.mockImplementation(
      async (entry: BrowseIndexEntry) => {
        const field = `${entry.username}/${entry.repo}`;
        const serialized = `pending|${JSON.stringify(entry)}`;
        pendingEntries = [
          ...pendingEntries.filter((pending) => pending.field !== field),
          { field, serialized, entry: structuredClone(entry) },
        ];
      },
    );
    pendingMocks.readPendingBrowseIndexEntries.mockImplementation(async () =>
      structuredClone(pendingEntries),
    );
    pendingMocks.acknowledgePendingBrowseIndexEntries.mockImplementation(
      async (
        acknowledged: Array<{
          field: string;
          serialized: string;
          entry: BrowseIndexEntry;
        }>,
      ) => {
        pendingEntries = pendingEntries.filter(
          (pending) =>
            !acknowledged.some(
              (candidate) =>
                candidate.field === pending.field &&
                candidate.serialized === pending.serialized,
            ),
        );
      },
    );
    storageMocks.getGzipJsonObject.mockImplementation(
      async (_bucket: string, key: string) => {
        const value = gzipObjects.get(key);
        return value === undefined ? null : structuredClone(value);
      },
    );
    storageMocks.getGzipJsonObjectWithEtag.mockImplementation(
      async (_bucket: string, key: string) => {
        const value = gzipObjects.get(key);
        return value === undefined
          ? null
          : {
              value: structuredClone(value),
              etag: '"test-manifest-etag"',
            };
      },
    );
    storageMocks.getJsonObject.mockImplementation(
      async (_bucket: string, key: string) => {
        const value = jsonObjects.get(key);
        return value === undefined ? null : structuredClone(value);
      },
    );
    storageMocks.putGzipJsonObject.mockImplementation(
      async (_bucket: string, key: string, payload: unknown) => {
        gzipObjects.set(key, structuredClone(payload));
      },
    );
    storageMocks.putBinaryObject.mockImplementation(
      async (_bucket: string, key: string, body: Buffer) => {
        binaryObjects.set(key, Buffer.from(body));
      },
    );
    storageMocks.getObjectStream.mockImplementation(
      async (_bucket: string, key: string) => {
        const body = binaryObjects.get(key);
        return body ? new Blob([new Uint8Array(body)]).stream() : null;
      },
    );
    storageMocks.deleteObject.mockImplementation(
      async (_bucket: string, key: string) => {
        gzipObjects.delete(key);
        binaryObjects.delete(key);
      },
    );
  });

  it("on a Worker, only queues the entry (the drain writes the index on a container)", async () => {
    const CONTEXT = Symbol.for("__cloudflare-context__");
    const globals = globalThis as Record<symbol, unknown>;
    globals[CONTEXT] = { env: {}, ctx: { waitUntil: () => undefined } };
    try {
      const written = await upsertBrowseIndexEntry({
        username: "Acme",
        repo: "Queued",
        lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
        stargazerCount: 1,
      });
      expect(written).toBeNull();
      expect(pendingMocks.enqueuePendingBrowseIndexEntry).toHaveBeenCalled();
      expect(storageMocks.putGzipJsonObject).not.toHaveBeenCalled();
    } finally {
      delete globals[CONTEXT];
    }
  });

  it("publishes a full snapshot before atomically committing its recent manifest", async () => {
    jsonObjects.set(LEGACY_KEY, {
      version: 1,
      updatedAt: "2026-03-27T12:00:00.000Z",
      entries: [
        {
          username: "older",
          repo: "repo",
          lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
          stargazerCount: 5,
        },
      ],
    });

    const entries = await upsertBrowseIndexEntry({
      username: "Acme",
      repo: "Demo",
      lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
      stargazerCount: 42,
    });

    expect(entries!.map(({ username, repo }) => `${username}/${repo}`)).toEqual(
      ["acme/demo", "older/repo"],
    );
    const snapshotCall = storageMocks.putGzipJsonObject.mock.calls[0];
    const manifestCall = storageMocks.putGzipJsonObject.mock.calls[1];
    expect(snapshotCall?.[0]).toBe(BUCKET);
    expect(snapshotCall?.[1]).toMatch(
      /^public\/v3\/_meta\/browse-index-snapshot-.+\.json\.gz$/,
    );
    expect(snapshotCall?.[2]).toMatchObject({ version: 3, entries });
    expect(manifestCall).toEqual([
      BUCKET,
      V3_MANIFEST_KEY,
      expect.objectContaining({
        version: 3,
        snapshotKey: snapshotCall?.[1],
        total: 2,
        entries,
        // The first pages of Most stars and of the default, Relevance.
        starred: [entries![0], entries![1]],
        relevant: expect.any(Array),
      }),
      { ifNoneMatch: true },
    ]);
    expect(
      storageMocks.putGzipJsonObject.mock.invocationCallOrder[0],
    ).toBeLessThan(storageMocks.putGzipJsonObject.mock.invocationCallOrder[1]!);
  });

  it("reads the committed snapshot without consulting legacy objects", async () => {
    seedAtomicIndex([
      {
        username: "vercel",
        repo: "next.js",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 130000,
      },
    ]);

    const result = await getBrowsePage({});

    expect(result.items[0]).toEqual(
      expect.objectContaining({ username: "vercel", repo: "next.js" }),
    );
    expect(storageMocks.getJsonObject).not.toHaveBeenCalled();
    expect(
      storageMocks.getGzipJsonObject.mock.calls.some(
        (call) => call[1] === V2_INDEX_KEY,
      ),
    ).toBe(false);
  });

  it("serves the recent projection directly from the atomic manifest", async () => {
    const entries = [
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      },
    ];
    seedAtomicIndex(entries);

    await expect(readRecentBrowseIndex()).resolves.toEqual({
      total: 1,
      entries,
    });
    expect(storageMocks.getGzipJsonObject).toHaveBeenCalledOnce();
    expect(storageMocks.getGzipJsonObject).toHaveBeenCalledWith(
      BUCKET,
      V3_MANIFEST_KEY,
    ); // A manifest that carries the most-starred list hands it on.
    const manifest = gzipObjects.get(V3_MANIFEST_KEY) as object;
    gzipObjects.set(V3_MANIFEST_KEY, {
      ...manifest,
      starred: entries,
      relevant: entries,
    });
    await expect(readRecentBrowseIndex()).resolves.toEqual({
      total: 1,
      entries,
      starred: entries,
      relevant: entries,
    });

    // Passing the manifest read as a hint to readBrowseIndex skips fetching
    // the manifest a second time and goes straight to the snapshot object.
    storageMocks.getGzipJsonObject.mockClear();
    storageMocks.getGzipJsonObjectWithEtag.mockClear();
    const recentHint = await readRecentBrowseIndex();
    expect(storageMocks.getGzipJsonObject).toHaveBeenCalledTimes(1);
    await expect(readBrowseIndex(recentHint)).resolves.toEqual(entries);
    expect(storageMocks.getGzipJsonObjectWithEtag).not.toHaveBeenCalled();
    expect(storageMocks.getGzipJsonObject).toHaveBeenCalledTimes(2);
  });

  it("keeps a language a newer entry lacks, and learns one an older entry has", async () => {
    seedAtomicIndex([
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
        language: "Go",
      },
      {
        username: "acme",
        repo: "other",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 7,
      },
    ]);

    await upsertBrowseIndexEntry({
      username: "acme",
      repo: "demo",
      lastSuccessfulAt: "2026-03-30T12:00:00.000Z",
      stargazerCount: 43,
    });
    const entries = await upsertBrowseIndexEntry({
      username: "acme",
      repo: "other",
      lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
      stargazerCount: 7,
      language: "Rust",
    });

    expect(entries).toEqual([
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-30T12:00:00.000Z",
        stargazerCount: 43,
        language: "Go",
      },
      {
        username: "acme",
        repo: "other",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 7,
        language: "Rust",
      },
    ]);
  });

  it("back-fills languages only where missing, never adding or removing entries", async () => {
    seedAtomicIndex([
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
        language: "Go",
      },
      {
        username: "acme",
        repo: "other",
        lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
        stargazerCount: 7,
      },
    ]);

    const changed = await applyBrowseIndexLanguages(
      new Map([
        ["acme/demo", { language: "Python", renamed: false }],
        ["acme/other", { language: "Rust", renamed: false }],
        ["not/listed", { language: "C", renamed: false }],
      ]),
    );

    expect(changed).toBe(1);
    expect(await readBrowseIndexEntries()).toEqual([
      expect.objectContaining({ repo: "demo", language: "Go" }),
      expect.objectContaining({ repo: "other", language: "Rust" }),
    ]);
  });

  it("marks an old name of a renamed repository and keeps its language", async () => {
    seedAtomicIndex([
      {
        username: "facebook",
        repo: "react",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      },
    ]);

    expect(
      await applyBrowseIndexLanguages(
        new Map([
          ["facebook/react", { language: "JavaScript", renamed: true }],
        ]),
      ),
    ).toBe(1);
    expect((await readBrowseIndexEntries())?.[0]).toMatchObject({
      language: "JavaScript",
      renamed: true,
    });
    // Learning it again changes nothing; a language is never taken off.
    expect(
      await applyBrowseIndexLanguages(
        new Map([["facebook/react", { language: null, renamed: true }]]),
      ),
    ).toBe(0);
  });

  it("does not rewrite a committed snapshot for a stale repository update", async () => {
    seedAtomicIndex([
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      },
    ]);

    const entries = await upsertBrowseIndexEntry({
      username: "acme",
      repo: "demo",
      lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
      stargazerCount: 99,
    });

    expect(entries![0]?.stargazerCount).toBe(42);
    expect(storageMocks.putGzipJsonObject).not.toHaveBeenCalled();
    expect(storageMocks.deleteObject).not.toHaveBeenCalled();
  });

  it("retries a failed manifest commit with a fresh staged snapshot", async () => {
    const previousSnapshotKey = seedAtomicIndex([
      {
        username: "older",
        repo: "repo",
        lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
        stargazerCount: 5,
      },
    ]);
    let manifestAttempts = 0;
    storageMocks.putGzipJsonObject.mockImplementation(
      async (_bucket: string, key: string, payload: unknown) => {
        if (key === V3_MANIFEST_KEY && manifestAttempts++ === 0) {
          throw new Error("transient manifest failure");
        }
        gzipObjects.set(key, structuredClone(payload));
      },
    );

    await expect(
      upsertBrowseIndexEntry({
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      }),
    ).resolves.toHaveLength(2);

    const snapshotKeys = storageMocks.putGzipJsonObject.mock.calls
      .map((call) => call[1] as string)
      .filter((key) => key.startsWith(V3_SNAPSHOT_PREFIX));
    expect(new Set(snapshotKeys).size).toBe(2);
    expect(manifestAttempts).toBe(2);
    expect(storageMocks.deleteObject).not.toHaveBeenCalled();
    expect(gzipObjects.get(V3_MANIFEST_KEY)).toMatchObject({
      retainedSnapshotKeys: expect.arrayContaining([previousSnapshotKey]),
    });
  });

  it("keeps an update journaled when materialization exhausts its retries", async () => {
    seedAtomicIndex([
      {
        username: "older",
        repo: "repo",
        lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
        stargazerCount: 5,
      },
    ]);
    storageMocks.putGzipJsonObject.mockImplementation(
      async (_bucket: string, key: string, payload: unknown) => {
        if (key === V3_MANIFEST_KEY) {
          throw new Error("R2 unavailable");
        }
        gzipObjects.set(key, structuredClone(payload));
      },
    );

    await expect(
      upsertBrowseIndexEntry({
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      }),
    ).rejects.toThrow("R2 unavailable");
    expect(pendingEntries).toHaveLength(1);
    expect(
      pendingMocks.acknowledgePendingBrowseIndexEntries,
    ).not.toHaveBeenCalled();

    storageMocks.putGzipJsonObject.mockImplementation(
      async (_bucket: string, key: string, payload: unknown) => {
        gzipObjects.set(key, structuredClone(payload));
      },
    );
    await expect(migrateBrowseIndexToAtomicV3()).resolves.toBe(2);
    expect(pendingEntries).toHaveLength(0);
    const page = await getBrowsePage({});
    expect(page.items[0]).toEqual(
      expect.objectContaining({ username: "acme", repo: "demo" }),
    );
  });

  it("keeps the committed index when cleanup of the previous snapshot fails", async () => {
    seedAtomicIndex(
      [
        {
          username: "older",
          repo: "repo",
          lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
          stargazerCount: 5,
        },
      ],
      "generation-0",
      Array.from({ length: 8 }, (_, index) => `generation-${index}`),
    );
    storageMocks.deleteObject.mockRejectedValue(new Error("cleanup failed"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      upsertBrowseIndexEntry({
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      }),
    ).resolves.toHaveLength(2);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("browse.index.snapshot_cleanup_failed"),
    );
  });

  it("falls back to the legacy manifest during migration", async () => {
    jsonObjects.set(LEGACY_KEY, {
      version: 1,
      updatedAt: "2026-03-29T12:00:00.000Z",
      entries: [
        {
          username: "acme",
          repo: "demo",
          lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
          stargazerCount: 42,
        },
      ],
    });

    const result = await getBrowsePage({});

    expect(result.items).toHaveLength(1);
    expect(storageMocks.getJsonObject).toHaveBeenCalledWith(BUCKET, LEGACY_KEY);
  });

  it("migrates a legacy index to an atomic snapshot and manifest", async () => {
    jsonObjects.set(LEGACY_KEY, {
      version: 1,
      updatedAt: "2026-03-29T12:00:00.000Z",
      entries: [
        {
          username: "Acme",
          repo: "Demo",
          lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
          stargazerCount: 42,
        },
      ],
    });

    await expect(migrateBrowseIndexToAtomicV3()).resolves.toBe(1);
    expect(gzipObjects.get(V3_MANIFEST_KEY)).toMatchObject({
      version: 3,
      total: 1,
      entries: [expect.objectContaining({ username: "acme", repo: "demo" })],
    });
  });

  it("does not rewrite an already-atomic index during migration", async () => {
    seedAtomicIndex([
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      },
    ]);

    await expect(migrateBrowseIndexToAtomicV3()).resolves.toBe(1);
    expect(storageMocks.putGzipJsonObject).not.toHaveBeenCalled();
    expect(storageMocks.deleteObject).not.toHaveBeenCalled();
  });

  it("refuses to migrate pending rows without a canonical baseline", async () => {
    pendingEntries = [
      {
        field: "acme/demo",
        serialized: "pending|acme/demo",
        entry: {
          username: "acme",
          repo: "demo",
          lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
          stargazerCount: 42,
        },
      },
    ];

    await expect(migrateBrowseIndexToAtomicV3()).rejects.toBeInstanceOf(
      BrowseIndexNotFoundError,
    );
    expect(storageMocks.putGzipJsonObject).not.toHaveBeenCalled();
    expect(pendingEntries).toHaveLength(1);
  });

  it("supports recent and star sorting, search, filtering, and pagination", async () => {
    jsonObjects.set(LEGACY_KEY, {
      version: 1,
      updatedAt: "2026-03-29T12:00:00.000Z",
      entries: [
        {
          username: "vercel",
          repo: "next.js",
          lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
          stargazerCount: 130000,
        },
        {
          username: "acme",
          repo: "demo",
          lastSuccessfulAt: "2026-03-28T12:00:00.000Z",
          stargazerCount: null,
        },
        {
          username: "vercel",
          repo: "swr",
          lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
          stargazerCount: 32000,
        },
      ],
    });

    const starsResult = await getBrowsePage({
      sort: "stars_desc",
    });
    const filteredResult = await getBrowsePage({
      q: "vercel",
      minStars: "1000",
      sort: "recent_desc",
      page: "2",
    });

    expect(
      starsResult.items.map((item) => `${item.username}/${item.repo}`),
    ).toEqual(["vercel/next.js", "vercel/swr", "acme/demo"]);
    expect(
      filteredResult.items.map((item) => `${item.username}/${item.repo}`),
    ).toEqual(["vercel/next.js", "vercel/swr"]);
    expect(filteredResult.total).toBe(2);
    expect(filteredResult.page).toBe(1);
  });

  it("writes the snapshot in columns too, and reads the columns first", async () => {
    seedAtomicIndex([
      {
        username: "older",
        repo: "repo",
        lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
        stargazerCount: 5,
      },
    ]);
    const entries = await upsertBrowseIndexEntry({
      username: "acme",
      repo: "demo",
      lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
      stargazerCount: 42,
      language: "Go",
    });

    const manifest = gzipObjects.get(V3_MANIFEST_KEY) as {
      generation: string;
      compactKey: string;
    };
    expect(manifest.compactKey).toBe(
      `${V3_COMPACT_PREFIX}${manifest.generation}.bin.gz`,
    );
    // The columns are stored before the manifest commits them.
    expect(binaryObjects.has(manifest.compactKey)).toBe(true);
    expect(
      storageMocks.putBinaryObject.mock.invocationCallOrder[0],
    ).toBeLessThan(
      storageMocks.putGzipJsonObject.mock.invocationCallOrder.at(-1)!,
    );

    storageMocks.getGzipJsonObject.mockClear();
    const source = await readBrowseIndex();
    expect(Array.isArray(source)).toBe(false);
    expect(storageMocks.getObjectStream).toHaveBeenCalledWith(
      BUCKET,
      manifest.compactKey,
    );
    // The JSON snapshot is not read at all.
    expect(
      storageMocks.getGzipJsonObject.mock.calls.some((call) =>
        String(call[1]).startsWith(V3_SNAPSHOT_PREFIX),
      ),
    ).toBe(false);
    await expect(readBrowseIndexEntries()).resolves.toEqual(entries);
    await expect(getBrowsePage({ q: "acme" })).resolves.toMatchObject({
      total: 1,
      items: [entries![0]],
    });

    // The manifest's recent index hands the columns' key on.
    storageMocks.getGzipJsonObjectWithEtag.mockClear();
    const hinted = await readBrowseIndex(await readRecentBrowseIndex());
    expect(Array.isArray(hinted)).toBe(false);
    expect(storageMocks.getGzipJsonObjectWithEtag).not.toHaveBeenCalled();
  });

  it("fails a read plainly when the columns it names cannot be read; the drain writes them again", async () => {
    seedAtomicIndex([
      {
        username: "older",
        repo: "repo",
        lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
        stargazerCount: 5,
      },
    ]);
    const entries = await upsertBrowseIndexEntry({
      username: "acme",
      repo: "demo",
      lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
      stargazerCount: 42,
    });
    const { compactKey } = gzipObjects.get(V3_MANIFEST_KEY) as {
      compactKey: string;
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const olderColumns = binaryObjects.get(compactKey)!;
    await upsertBrowseIndexEntry({
      username: "acme",
      repo: "newer",
      lastSuccessfulAt: "2026-03-30T12:00:00.000Z",
      stargazerCount: 1,
    });
    const latest = gzipObjects.get(V3_MANIFEST_KEY) as { compactKey: string };
    storageMocks.getGzipJsonObject.mockClear();

    // Missing, not columns at all, or another generation's: never the JSON
    // on a request path (it no longer fits in the isolate).
    for (const broken of [null, Buffer.from("not gzip"), olderColumns]) {
      if (broken) binaryObjects.set(latest.compactKey, broken);
      else binaryObjects.delete(latest.compactKey);
      await expect(readBrowseIndex()).rejects.toBeInstanceOf(
        BrowseIndexColumnsUnreadableError,
      );
      await expect(getBrowsePage({ q: "acme" })).rejects.toBeInstanceOf(
        BrowseIndexColumnsUnreadableError,
      );
      expect(storageMocks.getGzipJsonObject).not.toHaveBeenCalledWith(
        BUCKET,
        expect.stringContaining(V3_SNAPSHOT_PREFIX),
      );
      // The writer reads the JSON instead.
      await expect(readBrowseIndexEntries()).resolves.toHaveLength(3);
      storageMocks.getGzipJsonObject.mockClear();
    }
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("browse.index.compact_unreadable"),
    );
    expect(entries).toHaveLength(2);

    // The next drain writes the columns again, and reads work.
    await drainPendingBrowseIndex();
    const source = await readBrowseIndex();
    expect(Array.isArray(source)).toBe(false);
    await expect(getBrowsePage({ q: "acme" })).resolves.toMatchObject({
      total: 2,
    });
    expect(
      (gzipObjects.get(V3_MANIFEST_KEY) as { compactKey: string }).compactKey,
    ).not.toBe(latest.compactKey);
  });

  it("has the drain write columns for a generation that lacks them", async () => {
    seedAtomicIndex([
      {
        username: "acme",
        repo: "demo",
        lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
        stargazerCount: 42,
      },
    ]);
    const manifest = gzipObjects.get(V3_MANIFEST_KEY) as object;
    gzipObjects.set(V3_MANIFEST_KEY, {
      ...manifest,
      starred: [],
      relevant: [],
    });

    await expect(drainPendingBrowseIndex()).resolves.toBe(1);
    const written = gzipObjects.get(V3_MANIFEST_KEY) as {
      compactKey?: string;
    };
    expect(written.compactKey).toBeDefined();
    expect(binaryObjects.has(written.compactKey!)).toBe(true);

    // Once written, a drain with nothing pending writes nothing.
    storageMocks.putGzipJsonObject.mockClear();
    storageMocks.putBinaryObject.mockClear();
    await expect(drainPendingBrowseIndex()).resolves.toBe(1);
    expect(storageMocks.putGzipJsonObject).not.toHaveBeenCalled();
    expect(storageMocks.putBinaryObject).not.toHaveBeenCalled();
  });

  it("deletes a retired generation's columns with its snapshot", async () => {
    seedAtomicIndex(
      [
        {
          username: "older",
          repo: "repo",
          lastSuccessfulAt: "2026-03-27T12:00:00.000Z",
          stargazerCount: 5,
        },
      ],
      "generation-0",
      Array.from({ length: 8 }, (_, index) => `generation-${index}`),
    );

    await upsertBrowseIndexEntry({
      username: "acme",
      repo: "demo",
      lastSuccessfulAt: "2026-03-29T12:00:00.000Z",
      stargazerCount: 42,
    });

    const deleted = storageMocks.deleteObject.mock.calls.map((call) => call[1]);
    expect(deleted).toEqual(
      expect.arrayContaining([
        `${V3_SNAPSHOT_PREFIX}generation-7.json.gz`,
        `${V3_COMPACT_PREFIX}generation-7.bin.gz`,
      ]),
    );
    expect(deleted).toHaveLength(2);
  });

  it("fails cleanly when every browse index location is missing", async () => {
    await expect(
      getBrowsePage({
        sort: "recent_desc",
      }),
    ).rejects.toBeInstanceOf(BrowseIndexNotFoundError);
  });
});
