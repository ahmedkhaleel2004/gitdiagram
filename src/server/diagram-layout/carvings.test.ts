import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CompactCandidate } from "~/components/mermaid-diagram-carving";
import { layout, widthsFor } from "~/features/diagram/first-drawing.fixture";

const { callbacks } = vi.hoisted(() => ({
  callbacks: [] as (() => Promise<void>)[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  after: (callback: () => Promise<void>) => callbacks.push(callback),
}));

import { keepCarvings } from "./carvings";
import { storedLayoutKey } from "./keys";
import type { StoredLayoutRecord } from "./store";

const KEY = storedLayoutKey("lv1", "acme", "demo");
const context = globalThis as Record<symbol, unknown>;
const CONTEXT = Symbol.for("__cloudflare-context__");

/** An R2 bucket that keeps one etag per write, as R2 does (bare, no quotes). */
function fakeBucket() {
  const store = new Map<string, { body: string; etag: string }>();
  let writes = 0;
  const get = vi.fn(async (key: string) => {
    const item = store.get(key);
    return item ? { ...item, key, text: async () => item.body } : null;
  });
  const put = vi.fn(
    async (
      key: string,
      body: string,
      options?: { onlyIf?: { etagMatches?: string } },
    ) => {
      const wanted = options?.onlyIf?.etagMatches;
      if (wanted !== undefined && store.get(key)?.etag !== wanted) return null;
      const item = { body, etag: `e${++writes}` };
      store.set(key, item);
      return { key, ...item };
    },
  );
  const unused = vi.fn();
  return { store, get, put, head: unused, delete: unused, list: unused };
}

const candidates = [{ scale: 0.8, stretch: 1 }] as CompactCandidate[];
const record: StoredLayoutRecord = {
  version: "lv1",
  chartHash: "a",
  layout,
  text: widthsFor(layout),
  laidOutAt: "2026-12-24T00:00:00.000Z",
};
const events = () =>
  [...vi.mocked(console.info).mock.calls, ...vi.mocked(console.warn).mock.calls]
    .map(([line]) => JSON.parse(line as string) as Record<string, unknown>)
    .map(({ event, outcome, error }) => outcome ?? error ?? event);

describe("keepCarvings", () => {
  let bucket: ReturnType<typeof fakeBucket>;
  const stored = () => JSON.parse(bucket.store.get(KEY)!.body) as unknown;
  const settle = async () => {
    for (const callback of callbacks.splice(0)) await callback();
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    callbacks.length = 0;
    bucket = fakeBucket();
    context[CONTEXT] = { env: { R2_PUBLIC: bucket } };
    // The bucket here is the fake one above.
    vi.stubEnv("ALLOW_LIVE_STORAGE_IN_TESTS", "1");
    vi.stubEnv("R2_PUBLIC_BUCKET", "pub");
    vi.stubEnv("DIAGRAM_LAYOUT_BUCKET", "");
    vi.stubEnv("DIAGRAM_CARVING_VERSION", "cv1");
    vi.stubEnv("NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION", "lv1");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    return () => {
      delete context[CONTEXT];
      vi.unstubAllEnvs();
    };
  });

  it("adds them to the very record they came from, after the response, once", async () => {
    // A field a newer release added stays.
    const newer = { ...record, addedLater: 1 };
    await bucket.put(KEY, JSON.stringify(newer));
    bucket.put.mockClear();
    keepCarvings("Acme", "Demo", record, candidates);
    // A second page render of the same diagram, before the first has written.
    keepCarvings("Acme", "Demo", record, candidates);
    expect(bucket.get).not.toHaveBeenCalled();
    await settle();
    expect(stored()).toEqual({
      ...newer,
      carvings: { version: "cv1", candidates },
    });
    expect(bucket.put).toHaveBeenCalledOnce();
    expect(events()).toEqual(["stored", "kept"]);
  });

  it("never writes over a newer layout, not even one stored between its read and its write", async () => {
    const newer = JSON.stringify({ ...record, chartHash: "b" });
    // Already there when the page's response is out.
    await bucket.put(KEY, newer);
    keepCarvings("acme", "demo", record, candidates);
    await settle();
    expect(bucket.store.get(KEY)!.body).toBe(newer);

    // The same diagram laid out another way.
    const moved = structuredClone(record);
    moved.layout.nodes[0]!.x += 1;
    await bucket.put(KEY, JSON.stringify(moved));
    keepCarvings("acme", "demo", record, candidates);
    await settle();
    expect(stored()).toEqual(moved);

    // A render container stores one right after the read.
    await bucket.put(KEY, JSON.stringify(record));
    const item = bucket.store.get(KEY)!;
    bucket.get.mockImplementationOnce(async (key) => {
      await bucket.put(KEY, newer);
      return { ...item, key, text: async () => item.body };
    });
    keepCarvings("acme", "demo", record, candidates);
    await settle();
    expect(bucket.store.get(KEY)!.body).toBe(newer);
    expect(events()).toEqual(["changed", "changed", "changed"]);
  });

  it("never brings a deleted diagram's layout back", async () => {
    keepCarvings("acme", "demo", record, candidates);
    await settle();
    await bucket.put(KEY, JSON.stringify(record));
    const item = bucket.store.get(KEY)!;
    bucket.get.mockImplementationOnce(async (key) => {
      bucket.store.delete(KEY);
      return { ...item, key, text: async () => item.body };
    });
    keepCarvings("acme", "demo", record, candidates);
    await settle();
    expect(bucket.store.size).toBe(0);
    expect(events()).toEqual(["changed", "changed"]);
  });

  it("logs a failed write and throws nothing", async () => {
    await bucket.put(KEY, JSON.stringify(record));
    bucket.put.mockRejectedValueOnce(new Error("R2 is down"));
    keepCarvings("acme", "demo", record, candidates);
    await expect(settle()).resolves.toBeUndefined();
    expect(events()).toEqual(["R2 is down"]);
    expect(stored()).toEqual(record);
  });

  it("writes nothing off Cloudflare, where a local run may read the live bucket", () => {
    delete context[CONTEXT];
    keepCarvings("acme", "demo", record, candidates);
    expect(callbacks).toHaveLength(0);
  });
});
