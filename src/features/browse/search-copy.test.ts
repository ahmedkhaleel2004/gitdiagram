// @vitest-environment node
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrowseIndexEntry, BrowseQuery } from "./catalog";
import {
  BROWSE_MANIFEST_KEY,
  buildCompactBrowseIndex,
  getBrowsePageFromCompactIndex,
  gzipCompactBrowseIndex,
} from "./compact-index";
import { BROWSE_INDEX_MAX_AGE_MS, BrowseSearchCopy } from "./search-copy";

const MINUTE = 60_000;
const entries = (owner: string, count: number): BrowseIndexEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    username: owner,
    repo: `repo-${String(i).padStart(4, "0")}`,
    lastSuccessfulAt: new Date(Date.UTC(2026, 0, 1) - i * MINUTE).toISOString(),
    stargazerCount: i % 7 ? i : null,
    ...(i % 3 && { language: "Go" }),
  }));

/** A bucket of one manifest and its columns, counting what is downloaded. */
class Bucket {
  objects = new Map<string, { etag: string; bytes: Uint8Array<ArrayBuffer> }>();
  downloads: string[] = [];
  checks = 0;
  gate: Promise<void> | null = null;
  down = false;

  async publish(generation: string, list: BrowseIndexEntry[]) {
    const index = buildCompactBrowseIndex(list, generation);
    const compactKey = `compact-${generation}`;
    this.objects.set(compactKey, {
      etag: compactKey,
      bytes: await gzipCompactBrowseIndex(index),
    });
    this.manifest({ generation, compactKey });
    return index;
  }
  manifest(manifest: object, etag = JSON.stringify(manifest)) {
    this.objects.set(BROWSE_MANIFEST_KEY, {
      etag,
      bytes: new Uint8Array(gzipSync(JSON.stringify(manifest))),
    });
  }
  async get(key: string, options?: { onlyIf?: { etagDoesNotMatch: string } }) {
    this.checks += 1;
    await this.gate;
    if (this.down) throw new Error("R2 is down");
    const object = this.objects.get(key);
    if (!object) return null;
    if (options?.onlyIf?.etagDoesNotMatch === object.etag)
      return { etag: object.etag };
    this.downloads.push(key);
    return { etag: object.etag, body: new Blob([object.bytes]).stream() };
  }
}

const url = "https://gitdiagram.com/__gitdiagram/browse-search";
const check = (copy: BrowseSearchCopy) => copy.answer(new Request(url));
const ask = (
  copy: BrowseSearchCopy,
  query: BrowseQuery,
  maxAgeMs = BROWSE_INDEX_MAX_AGE_MS,
) =>
  copy.answer(
    new Request(url, {
      method: "POST",
      body: JSON.stringify({ query, maxAgeMs }),
    }),
  );
const ownerOf = async (response: Response) =>
  ((await response.json()) as { items: BrowseIndexEntry[] }).items[0]?.username;

describe("BrowseSearchCopy", () => {
  let bucket: Bucket;
  let copy: BrowseSearchCopy;
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    bucket = new Bucket();
    copy = new BrowseSearchCopy(bucket);
  });
  afterEach(() => {
    vi.useRealTimers();
    errors.mockRestore();
  });

  it("answers the same bytes as the index it loaded", async () => {
    const index = await bucket.publish("one", entries("one", 1_200));
    expect((await check(copy)).status).toBe(200);
    for (const query of [
      { q: "repo-00" },
      { q: " REPO-1 ", sort: "stars_desc", page: "3" },
      { q: "\ud800" },
      { q: "nothing" },
      { minStars: "100", sort: "bogus", page: "-4", rotation: null },
      { sort: "name", page: 1e9 },
      { page: "60", rotation: Math.floor(Date.now() / 3_600_000) },
    ] satisfies BrowseQuery[])
      expect(await (await ask(copy, query)).text()).toBe(
        JSON.stringify(getBrowsePageFromCompactIndex(index, query)),
      );
  });

  it("refuses at once while it loads, reading storage once for everyone", async () => {
    await bucket.publish("one", entries("one", 30));
    let open!: () => void;
    bucket.gate = new Promise((resolve) => (open = resolve));
    const answers = await Promise.all([
      ask(copy, { q: "repo" }),
      ask(copy, { q: "repo" }),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([503, 503]);
    open();
    expect((await check(copy)).status).toBe(200);
    expect(bucket.downloads).toEqual([BROWSE_MANIFEST_KEY, "compact-one"]);
    expect(await ownerOf(await ask(copy, { q: "repo" }))).toBe("one");
  });

  it("picks up a new index behind the old one, and downloads nothing when unchanged", async () => {
    await bucket.publish("one", entries("one", 30));
    await check(copy);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await check(copy);
    expect(bucket.downloads).toHaveLength(2);

    await bucket.publish("two", entries("two", 30));
    let open!: () => void;
    bucket.gate = new Promise((resolve) => (open = resolve));
    await vi.advanceTimersByTimeAsync(MINUTE); // its own timer starts the read
    expect(await ownerOf(await ask(copy, { q: "repo" }))).toBe("one");
    open();
    await check(copy);
    expect(await ownerOf(await ask(copy, { q: "repo" }))).toBe("two");
  });

  it("keeps the columns when only the manifest was written again", async () => {
    await bucket.publish("one", entries("one", 30));
    await check(copy);
    bucket.manifest({ generation: "one", compactKey: "compact-one" }, "again");
    await check(copy);
    expect(
      bucket.downloads.filter((key) => key === "compact-one"),
    ).toHaveLength(1);
  });

  it("never answers from a check older than the caller accepts, or than five minutes", async () => {
    await bucket.publish("one", entries("one", 30));
    await check(copy);
    bucket.down = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await ask(copy, { q: "repo" }, 500)).status).toBe(503);
    expect((await ask(copy, { q: "repo" }, 1_000)).status).toBe(200);
    await vi.advanceTimersByTimeAsync(BROWSE_INDEX_MAX_AGE_MS - 1_000);
    expect((await ask(copy, { q: "repo" })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(1);
    expect((await ask(copy, { q: "repo" }, Infinity)).status).toBe(503);
    expect(errors).toHaveBeenCalledWith(
      expect.stringContaining("browse.search_copy.refresh_failed"),
    );
  });

  it("refuses an index it cannot trust, and loads the next good one", async () => {
    await bucket.publish("one", entries("one", 30));
    bucket.manifest({ generation: "two", compactKey: "compact-one" });
    expect((await check(copy)).status).toBe(503);
    bucket.manifest({ generation: "two", compactKey: "compact-two" });
    expect((await check(copy)).status).toBe(503);
    bucket.manifest({ generation: "old", snapshotKey: "json-only" });
    expect((await check(copy)).status).toBe(503);
    await bucket.publish("two", entries("two", 30));
    expect((await check(copy)).status).toBe(200);
  });

  it("keeps the later index when a read given up on finishes last", async () => {
    await bucket.publish("one", entries("one", 30));
    await check(copy);
    await bucket.publish("two", entries("two", 30));
    let open!: () => void;
    bucket.gate = new Promise((resolve) => (open = resolve));
    const slow = check(copy);
    await vi.advanceTimersByTimeAsync(31_000);
    bucket.gate = null;
    await bucket.publish("three", entries("three", 30));
    expect((await check(copy)).status).toBe(200);
    open();
    await slow;
    await check(copy);
    expect(await ownerOf(await ask(copy, { q: "repo" }))).toBe("three");
  });

  it("starts a read again when one hangs, and stops checking when nobody asks", async () => {
    await bucket.publish("one", entries("one", 30));
    bucket.gate = new Promise(() => undefined);
    void check(copy);
    await vi.advanceTimersByTimeAsync(31_000);
    bucket.gate = null;
    expect((await check(copy)).status).toBe(200);

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    const checks = bucket.checks;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(bucket.checks).toBe(checks);
  });
});
