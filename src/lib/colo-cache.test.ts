// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  IncrementalCache,
  NextModeTagCache,
  Queue,
} from "@opennextjs/aws/types/overrides.js";

import { gunzipSync, gzipSync } from "node:zlib";
import {
  CACHE_ENTRY_PATH,
  FULL_PATH_HEADER,
  acceptsGzip,
  answerFromCopy,
  answerFromEntry,
  edgePageRequest,
  entryAbsentResponse,
  entryResponse,
  isCurrentEntry,
  isManualEncodedResponse,
  keepEntryFromServer,
  kvPageKey,
  resolveRouteCacheEntry,
  responseFromGzip,
  setRouteCache,
  type CurrentEntry,
  type KvNamespace,
  type RequestContext,
  type RouteCacheManifest,
  setRequestContext,
  takeWantedEntry,
  warmCopyFromServer,
  withBackgroundSend,
  withColoCache,
  withColoPurge,
} from "./colo-cache";

// A Cache API location: copies by address (raw binary bodies, and their headers).
const held = new Map<string, Uint8Array>();
const heldHeaders = new Map<string, [string, string][]>();
const fakeCache = {
  match: async (key: string) =>
    held.has(key)
      ? new Response(new Uint8Array(held.get(key)!), {
          headers: heldHeaders.get(key),
        })
      : undefined,
  put: async (key: string, response: Response) => {
    heldHeaders.set(key, [...response.headers]);
    held.set(key, new Uint8Array(await response.arrayBuffer()));
  },
  delete: async (key: string) => held.delete(key),
};

let background: Promise<unknown>[] = [];
const settle = async () => {
  while (background.length) {
    const work = background;
    background = [];
    await Promise.all(work);
  }
};

const page = (html: string, tags = "_N_T_/acme/demo,diagram:acme/demo") => ({
  type: "app" as const,
  html,
  meta: { headers: { "x-next-cache-tags": tags } },
});

function fakeStore(
  entries: Record<string, { value: unknown; lastModified: number }>,
) {
  const store = {
    name: "fake",
    get: vi.fn(async (key: string) => {
      const entry = entries[key];
      // A fresh object each time, as R2 gives.
      return entry ? structuredClone(entry) : null;
    }),
    set: vi.fn(async (key: string, value: unknown) => {
      entries[key] = {
        value: structuredClone(value),
        lastModified: Date.now(),
      };
    }),
    delete: vi.fn(async (key: string) => {
      delete entries[key];
    }),
  };
  return store as unknown as IncrementalCache & typeof store;
}

const judge = {
  revalidated: false,
  stale: false,
  hasBeenRevalidated: vi.fn(async () => judge.revalidated),
  isStale: vi.fn(async () => judge.stale),
};

const globals = globalThis as Record<string, unknown>;

let request: ReturnType<RequestContext>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-02T12:00:00Z"));
  held.clear();
  background = [];
  judge.revalidated = false;
  judge.stale = false;
  judge.hasBeenRevalidated.mockClear();
  judge.isStale.mockClear();
  vi.stubGlobal("caches", { open: async () => fakeCache });
  // Workers' Web Crypto has MD5 (the ETag OpenNext computes); Node's does not.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(
    async (_algorithm, data) =>
      new Uint8Array(
        createHash("md5")
          .update(new Uint8Array(data as ArrayBuffer))
          .digest(),
      ).buffer,
  );
  globals.tagCache = judge;
  delete globals.__GITDIAGRAM_ROUTING_WORKER__;
  // One request for the whole test (the same objects every time, as the
  // Worker runtime gives).
  request = {
    ctx: { waitUntil: (work: Promise<unknown>) => void background.push(work) },
    env: {},
  };
  setRequestContext(() => request);
});

afterEach(() => {
  vi.useRealTimers();
  setRouteCache(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("withColoCache", () => {
  it("reads R2 once, then answers from the location's copy alone", async () => {
    const store = fakeStore({
      "/acme/demo": { value: page("one"), lastModified: 1000 },
    });
    const cache = withColoCache(store);

    const first = await cache.get("/acme/demo");
    expect(first?.shouldBypassTagCache).toBeUndefined();
    expect(first?.lastModified).toBe(1000);
    await settle();
    expect(held.size).toBe(1);

    const second = await cache.get("/acme/demo");
    expect((second?.value as { html: string }).html).toBe("one");
    expect(second?.lastModified).toBe(1000);
    // The tag cache is not asked about a copy.
    expect(second?.shouldBypassTagCache).toBe(true);
    await settle();
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it("keeps the tags OpenNext strips from the entry it is given", async () => {
    const store = fakeStore({
      "/acme/demo": { value: page("one"), lastModified: 1000 },
    });
    const cache = withColoCache(store);
    const entry = await cache.get("/acme/demo");
    // What OpenNext's getTagsFromValue does to the entry.
    delete (
      entry!.value as { meta: { headers: Record<string, string | undefined> } }
    ).meta.headers["x-next-cache-tags"];
    await settle();
    const copy = await cache.get("/acme/demo");
    expect(
      (copy!.value as ReturnType<typeof page>).meta.headers[
        "x-next-cache-tags"
      ],
    ).toBe("_N_T_/acme/demo,diagram:acme/demo");
  });

  it.each(["revalidated", "stale"] as const)(
    "keeps no copy of an entry the tag cache calls %s",
    async (verdict) => {
      judge[verdict] = true;
      const store = fakeStore({
        "/acme/demo": { value: page("old"), lastModified: 1000 },
      });
      const cache = withColoCache(store);
      expect(await cache.get("/acme/demo")).not.toBeNull();
      await settle();
      expect(held.size).toBe(0);
      expect(judge.hasBeenRevalidated).toHaveBeenCalledWith(
        ["_N_T_/acme/demo", "diagram:acme/demo"],
        1000,
      );
    },
  );

  it("answers from an old copy at once and replaces it after the response", async () => {
    const entries = {
      "/acme/demo": { value: page("one"), lastModified: 1000 },
    };
    const store = fakeStore(entries);
    const cache = withColoCache(store);
    await cache.get("/acme/demo");
    await settle();

    // Re-rendered somewhere else.
    entries["/acme/demo"] = { value: page("two"), lastModified: 2000 };
    vi.advanceTimersByTime(29_000);
    expect(
      ((await cache.get("/acme/demo"))!.value as { html: string }).html,
    ).toBe("one");
    await settle();
    expect(store.get).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    const stale = await cache.get("/acme/demo");
    expect((stale!.value as { html: string }).html).toBe("one");
    await settle();
    expect(store.get).toHaveBeenCalledTimes(2);
    const fresh = await cache.get("/acme/demo");
    expect((fresh!.value as { html: string }).html).toBe("two");
    expect(fresh!.lastModified).toBe(2000);
  });

  it("drops a copy whose page was revalidated elsewhere", async () => {
    const store = fakeStore({
      "/acme/demo": { value: page("one"), lastModified: 1000 },
    });
    const cache = withColoCache(store);
    await cache.get("/acme/demo");
    await settle();

    judge.revalidated = true;
    vi.advanceTimersByTime(31_000);
    await cache.get("/acme/demo");
    await settle();
    expect(held.size).toBe(0);
    // The next request takes the tag cache's verdict on the R2 entry.
    const next = await cache.get("/acme/demo");
    expect(next?.shouldBypassTagCache).toBeUndefined();
  });

  it("drops a copy whose entry left R2", async () => {
    const entries: Record<string, { value: unknown; lastModified: number }> = {
      "/acme/demo": { value: page("one"), lastModified: 1000 },
    };
    const cache = withColoCache(fakeStore(entries));
    await cache.get("/acme/demo");
    await settle();
    delete entries["/acme/demo"];
    vi.advanceTimersByTime(31_000);
    await cache.get("/acme/demo");
    await settle();
    expect(await cache.get("/acme/demo")).toBeNull();
  });

  it("puts a page rendered here into this location at once", async () => {
    const store = fakeStore({});
    const cache = withColoCache(store);
    await cache.set("/acme/demo", page("new") as never);
    const copy = await cache.get("/acme/demo");
    expect((copy!.value as { html: string }).html).toBe("new");
    expect(copy!.shouldBypassTagCache).toBe(true);
    expect(store.get).not.toHaveBeenCalled();
  });

  it("keeps no copy of an entry of megabytes", async () => {
    const sitemap = {
      type: "route" as const,
      body: "x".repeat(1_600_000),
      meta: { headers: { "x-next-cache-tags": "_N_T_/huge/page" } },
    };
    const entries: Record<string, { value: unknown; lastModified: number }> =
      {};
    const store = fakeStore(entries);
    const cache = withColoCache(store);
    await cache.set("/huge/page", sitemap as never);
    expect(held.size).toBe(0);
    expect(await cache.get("/huge/page")).not.toBeNull();
    await settle();
    expect(held.size).toBe(0);
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it("leaves data-cache entries to the tag cache", async () => {
    const store = fakeStore({
      abc: {
        value: { kind: "FETCH", tags: ["diagram:acme/demo"] },
        lastModified: 1000,
      },
    });
    const cache = withColoCache(store);
    await cache.get("abc", "fetch");
    await settle();
    const copy = await cache.get("abc", "fetch");
    expect(copy?.shouldBypassTagCache).toBe(false);
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it("hands another location a page's entry only while it is current", async () => {
    const entries = {
      "/acme/demo": { value: page("one"), lastModified: 1000 },
    };
    const store = fakeStore(entries);
    const cache = withColoCache(store);

    // From R2, judged by the tag cache.
    expect(await cache.entryForLocation("/acme/demo", false)).toEqual({
      value: page("one"),
      lastModified: 1000,
    });
    expect(judge.hasBeenRevalidated).toHaveBeenCalled();
    await settle();
    // Then from this location's copy.
    expect(
      isCurrentEntry(await cache.entryForLocation("/acme/demo", false)),
    ).toBe(true);
    expect(store.get).toHaveBeenCalledTimes(1);
    expect(await cache.entryForLocation("/missing/page", false)).toEqual({
      absent: "missing",
    });

    // A location rechecking its copy takes this one only if it was checked
    // in the last ten seconds; otherwise R2 and the tag cache are asked, and
    // the copy here is brought in line.
    entries["/acme/demo"] = { value: page("two"), lastModified: 2000 };
    vi.advanceTimersByTime(9_000);
    const recent = await cache.entryForLocation("/acme/demo", true);
    expect((recent as CurrentEntry).value).toMatchObject({ html: "one" });
    vi.advanceTimersByTime(2_000);
    const fresh = await cache.entryForLocation("/acme/demo", true);
    expect((fresh as CurrentEntry).value).toMatchObject({ html: "two" });
    expect(
      ((await cache.get("/acme/demo"))!.value as { html: string }).html,
    ).toBe("two");

    vi.advanceTimersByTime(11_000);
    judge.revalidated = true;
    expect(await cache.entryForLocation("/acme/demo", true)).toEqual({
      absent: "invalidated",
    });
    expect(held.size).toBe(0);
    expect(await cache.entryForLocation("/acme/demo", false)).toEqual({
      absent: "invalidated",
    });
  });

  it("looks in R2 once for a page that is not there", async () => {
    const store = fakeStore({});
    const cache = withColoCache(store);
    // The server looks for the visitor's location, then renders: the render
    // asks the cache again.
    expect(await cache.entryForLocation("/acme/new", false)).toEqual({
      absent: "missing",
    });
    expect(await cache.get("/acme/new")).toBeNull();
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  describe("in the routing Worker", () => {
    const asked: Request[] = [];
    let answer: () => Response;

    beforeEach(() => {
      globals.__GITDIAGRAM_ROUTING_WORKER__ = true;
      asked.length = 0;
      answer = () => new Response(null, { status: 404 });
      request.env = {
        CRON_SECRET: "s3cret",
        SITE_ORIGIN: "https://gitdiagram.com",
        SERVER_VERSION_OVERRIDE: 'gitdiagram-server="v1"',
        SERVER: {
          fetch: async (sent: Request) => {
            asked.push(sent);
            return answer();
          },
        },
      };
    });

    it("marks a page it has no copy of as wanted from the server, and reads no store", async () => {
      const store = fakeStore({});
      const cache = withColoCache(store);
      expect(await cache.get("/acme/demo")).toBeNull();
      expect(takeWantedEntry(request.ctx)).toBe("/acme/demo");
      // Taken once.
      expect(takeWantedEntry(request.ctx)).toBeUndefined();
      expect(asked).toHaveLength(0);
      expect(store.get).not.toHaveBeenCalled();
    });

    it("keeps the entry the server answers with and then answers from it", async () => {
      const store = fakeStore({});
      const cache = withColoCache(store);
      // As the server sends it: gzipped.
      // The Cache API does not show the copy yet: the routing layer's second
      // look for this request still finds the entry.
      const put = fakeCache.put;
      let finishPut: () => void = () => undefined;
      fakeCache.put = async (key, response) => {
        await new Promise<void>((resolve) => (finishPut = resolve));
        await put(key, response);
      };
      const kept = await keepEntryFromServer(
        request.ctx,
        "/acme/demo",
        entryResponse({ value: page("one"), lastModified: 1000 }),
      );
      fakeCache.put = put;
      expect(kept).toBe(true);
      expect(held.size).toBe(0);
      const entry = await cache.get("/acme/demo");
      expect((entry!.value as { html: string }).html).toBe("one");
      expect(entry!.lastModified).toBe(1000);
      // The server only hands out current entries.
      expect(entry!.shouldBypassTagCache).toBe(true);
      expect(takeWantedEntry(request.ctx)).toBeUndefined();
      expect(judge.hasBeenRevalidated).not.toHaveBeenCalled();
      // Then the copy is written, and later requests are answered from it.
      finishPut();
      await settle();
      expect(held.size).toBe(1);
      expect(await cache.get("/acme/demo")).not.toBeNull();
      expect(takeWantedEntry(request.ctx)).toBeUndefined();

      expect(
        await keepEntryFromServer(
          request.ctx,
          "/acme/other",
          new Response("not an entry"),
        ),
      ).toBe(false);
    });

    it("rechecks an old copy against the server", async () => {
      const cache = withColoCache(fakeStore({}));
      await keepEntryFromServer(
        request.ctx,
        "/acme/demo",
        entryResponse({ value: page("one"), lastModified: 1000 }),
      );
      // The request it was handed to takes it; later ones read the copy.
      await cache.get("/acme/demo");
      await settle();

      vi.advanceTimersByTime(31_000);
      answer = () => entryResponse({ value: page("two"), lastModified: 2000 });
      expect(
        ((await cache.get("/acme/demo"))!.value as { html: string }).html,
      ).toBe("one");
      await settle();
      expect(asked).toHaveLength(1);
      const sent = new URL(asked[0]!.url);
      expect(sent.origin).toBe("https://gitdiagram.com");
      expect(sent.pathname).toBe(CACHE_ENTRY_PATH);
      expect(sent.searchParams.get("key")).toBe("/acme/demo");
      expect(sent.searchParams.get("fresh")).toBe("1");
      expect(asked[0]!.headers.get("authorization")).toBe("Bearer s3cret");
      expect(
        asked[0]!.headers.get("cloudflare-workers-version-overrides"),
      ).toBe('gitdiagram-server="v1"');
      expect(
        ((await cache.get("/acme/demo"))!.value as { html: string }).html,
      ).toBe("two");

      // The server cannot be asked: the copy stays.
      vi.advanceTimersByTime(31_000);
      answer = () => new Response(null, { status: 503 });
      await cache.get("/acme/demo");
      await settle();
      expect(held.size).toBe(1);

      // Revalidated: the copy goes, and the next request goes to the server.
      vi.advanceTimersByTime(31_000);
      answer = () => new Response(null, { status: 404 });
      await cache.get("/acme/demo");
      await settle();
      expect(held.size).toBe(0);
    });

    it("never looks for a page under the site's own paths, or for data", async () => {
      const store = fakeStore({});
      const cache = withColoCache(store);
      expect(await cache.get("/api/video")).toBeNull();
      expect(await cache.get("/phx9a/e")).toBeNull();
      expect(await cache.get("/sitemap/0.xml")).toBeNull();
      expect(
        await cache.get("/route-cache/APP_ROUTE/abc123/$/sitemap/0.xml"),
      ).toBeNull();
      expect(await cache.get("abc", "fetch")).toBeNull();
      expect(takeWantedEntry(request.ctx)).toBeUndefined();
      await cache.get("/apiary/demo");
      expect(takeWantedEntry(request.ctx)).toBe("/apiary/demo");
      const page = "/route-cache/APP_PAGE/abc123/$/sitemaps/demo";
      await cache.get(page);
      expect(takeWantedEntry(request.ctx)).toBe(page);
      expect(asked).toHaveLength(0);
      expect(store.get).not.toHaveBeenCalled();
    });
  });

  it("falls back to R2 when the Cache API fails", async () => {
    vi.spyOn(fakeCache, "match").mockRejectedValue(new Error("unavailable"));
    const store = fakeStore({
      "/down/cache": { value: page("one"), lastModified: 1000 },
    });
    const entry = await withColoCache(store).get("/down/cache");
    expect((entry!.value as { html: string }).html).toBe("one");
  });
});

describe("withColoPurge", () => {
  const tagCache = () => {
    // The wrapper replaces methods on the object it is given.
    const inner = {
      writeTags: vi.fn(async () => undefined),
      hasBeenRevalidated: vi.fn(async () => false),
      isStale: vi.fn(async () => true),
    };
    const wrapped = withColoPurge({
      mode: "nextMode",
      name: "fake",
      getLastRevalidated: async () => 0,
      ...inner,
    } as unknown as NextModeTagCache);
    return { inner, wrapped };
  };

  it("drops this location's copy of a revalidated path", async () => {
    const store = fakeStore({});
    const cache = withColoCache(store);
    await cache.set("/acme/demo", page("one") as never);
    await cache.set("/index", page("home", "_N_T_/") as never);
    await cache.set("/other/repo", page("other") as never);
    expect(held.size).toBe(3);

    const { inner, wrapped } = tagCache();
    await wrapped.writeTags([
      { tag: "_N_T_/acme/demo", expire: Date.now() },
      "_N_T_/",
      "diagram:other/repo",
    ]);
    expect(inner.writeTags).toHaveBeenCalledTimes(1);
    expect([...held.keys()].map((key) => decodeURIComponent(key))).toEqual([
      expect.stringContaining("/other/repo.cache"),
    ]);
  });

  it("has the server next to the data drop its copy too", async () => {
    const sent: Request[] = [];
    request.env = {
      CRON_SECRET: "s3cret",
      SITE_ORIGIN: "https://gitdiagram.com",
      PLACED_SERVER: {
        fetch: async (asked: Request) => {
          sent.push(asked);
          return new Response(null, { status: 204 });
        },
      },
    };
    const { wrapped } = tagCache();
    await wrapped.writeTags(["_N_T_/acme/demo", "diagram:acme/demo"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("POST");
    expect(new URL(sent[0]!.url).pathname).toBe(CACHE_ENTRY_PATH);
    expect(sent[0]!.headers.get("authorization")).toBe("Bearer s3cret");
    expect(await sent[0]!.json()).toEqual({ drop: ["/acme/demo"] });

    // Nothing to drop: nothing is sent.
    await wrapped.writeTags(["diagram:acme/demo"]);
    expect(sent).toHaveLength(1);
  });

  it("asks whether the tags are stale alongside whether they were revalidated", async () => {
    const { inner, wrapped } = tagCache();
    const tags = ["_N_T_/acme/demo"];
    expect(await wrapped.hasBeenRevalidated(tags, 1000)).toBe(false);
    expect(inner.isStale).toHaveBeenCalledTimes(1);
    expect(await wrapped.isStale!(tags, 1000)).toBe(true);
    // Collected, not asked again.
    expect(inner.isStale).toHaveBeenCalledTimes(1);
    // A question nobody prepared is asked directly.
    expect(await wrapped.isStale!(tags, 2000)).toBe(true);
    expect(inner.isStale).toHaveBeenCalledTimes(2);
  });
});

describe("withBackgroundSend", () => {
  it("sends after the response, once per revalidation", async () => {
    let finish: () => void = () => undefined;
    const inner = {
      name: "fake",
      send: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
    };
    const queue = withBackgroundSend(inner as unknown as Queue);
    const message = {
      MessageBody: { host: "gitdiagram.com", url: "/acme/demo" },
      MessageDeduplicationId: "a",
      MessageGroupId: "g",
    };
    // Resolves without waiting for the queue.
    await queue.send(message as never);
    await queue.send(message as never);
    expect(inner.send).toHaveBeenCalledTimes(1);
    finish();
    await settle();

    vi.advanceTimersByTime(61_000);
    await queue.send(message as never);
    expect(inner.send).toHaveBeenCalledTimes(2);
    finish();
    await settle();
  });
});

const tagCacheFor = () => ({
  wrapped: withColoPurge({
    mode: "nextMode",
    name: "fake",
    getLastRevalidated: async () => 0,
    writeTags: async () => undefined,
    hasBeenRevalidated: async () => false,
    isStale: async () => false,
  } as unknown as NextModeTagCache),
});

const realImmediate = globalThis.setImmediate;

/** A page GET as the edge Worker answers it (cloudflare/edge-handler.ts). */
async function fromCopy(
  asked: Request,
  url: URL,
  env: Parameters<typeof answerFromCopy>[2],
  ctx: Parameters<typeof answerFromCopy>[3],
  build: string,
  restart?: () => Promise<unknown>,
  options: {
    routeCache?: RouteCacheManifest;
    onTier?: (tier: "colo" | "kv", durationMs: number) => void;
  } = {},
) {
  const { routeCache, onTier } = options;
  const target = edgePageRequest(asked, url, routeCache);
  return (
    target &&
    answerFromCopy(asked, url, env, ctx, build, restart, {
      routeCache,
      allowRsc: true,
      target,
      onTier,
    })
  );
}

describe("answerFromCopy", () => {
  const env = { CRON_SECRET: "s3cret", SITE_ORIGIN: "https://gitdiagram.com" };
  const waiting: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (work: Promise<unknown>) => void waiting.push(work),
  };
  const ask = (
    path: string,
    headers: Record<string, string> = {},
    method = "GET",
  ) => {
    const url = new URL(path, "https://gitdiagram.com");
    return fromCopy(
      new Request(url, { method, headers }),
      url,
      env,
      ctx,
      "no-build-id",
    );
  };
  const appPage = (overrides: Record<string, unknown> = {}) => ({
    type: "app",
    html: "<!DOCTYPE html><p>hello</p>",
    rsc: "0:{}",
    revalidate: 300,
    meta: {
      headers: {
        "x-nextjs-stale-time": "300",
        "x-next-cache-tags": "_N_T_/acme/demo",
      },
    },
    ...overrides,
  });
  const hold = (key: string, value: unknown) =>
    withColoCache(fakeStore({})).set(key, value as never);

  beforeEach(() => {
    waiting.length = 0;
  });

  it("answers a held page as OpenNext's cache interceptor would", async () => {
    await hold("/acme/demo", appPage());
    vi.advanceTimersByTime(100_000);
    const response = await ask("/acme/demo?utm_source=x");
    expect(response!.status).toBe(200);
    expect(await response!.text()).toBe("<!DOCTYPE html><p>hello</p>");
    expect(Object.fromEntries(response!.headers)).toEqual({
      "cache-control": "s-maxage=200, stale-while-revalidate=2592000",
      "content-type": "text/html; charset=utf-8",
      // md5 of the body, quoted.
      etag: '"d3700297557844f664c6d740fa566557"',
      // The body depends on what the visitor accepts (gzip or not).
      vary: "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url, Accept-Encoding",
      "x-nextjs-stale-time": "300",
      "x-opennext-cache": "HIT",
    });
  });

  it("finds the home page and paths with a trailing slash", async () => {
    await hold("/index", appPage());
    await hold("/videos", appPage({ revalidate: false }));
    expect(await ask("/")).not.toBeNull();
    const videos = await ask("/videos/");
    expect(videos!.headers.get("cache-control")).toBe(
      "s-maxage=31536000, stale-while-revalidate=2592000",
    );
  });

  it.each([
    ["an odd RSC request", "/acme/demo", { rsc: "2" }, "GET"],
    ["a forged Server Action", "/acme/demo", { "next-action": "x" }, "GET"],
    ["a revalidation", "/acme/demo", { "x-prerender-revalidate": "id" }, "GET"],
    ["a preview", "/acme/demo", { cookie: "a=1; __prerender_bypass=x" }, "GET"],
    [
      "an explicit full-path request",
      "/acme/demo",
      { [FULL_PATH_HEADER]: "1" },
      "GET",
    ],
    ["a HEAD", "/acme/demo", {}, "HEAD"],
    ["a POST", "/acme/demo", {}, "POST"],
    ["an encoded path", "/acme/de%6Do", {}, "GET"],
    ["a doubled slash", "/acme//demo", {}, "GET"],
    ["a page it does not hold", "/acme/other", {}, "GET"],
    ["a path that is never a page", "/api/video", {}, "GET"],
  ])("leaves %s to the routing layer", async (_name, path, headers, method) => {
    await hold("/acme/demo", appPage());
    await hold("/api/video", appPage());
    expect(await ask(path, headers, method)).toBeNull();
  });

  it.each([
    ["a route answer", { type: "route", body: "x", html: undefined }],
    ["an error page", { meta: { status: 404, headers: {} } }],
    ["an entry without a lifetime", { revalidate: undefined }],
  ])("leaves %s to the routing layer", async (_name, overrides) => {
    await hold("/acme/demo", appPage(overrides));
    expect(await ask("/acme/demo")).toBeNull();
  });

  it("is kept in step with the entry: replaced, dropped, or removed with it", async () => {
    const cache = withColoCache(fakeStore({}));
    await cache.set("/acme/demo", appPage() as never);
    // The entry (for OpenNext) and the ready HTML + RSC forms (for the edge Worker).
    expect(held.size).toBe(3);
    expect(await ask("/acme/demo")).not.toBeNull();

    // The page now renders an error: nothing finished is kept for it.
    await cache.set(
      "/acme/demo",
      appPage({ meta: { status: 404, headers: {} } }) as never,
    );
    expect(held.size).toBe(1);
    expect(await ask("/acme/demo")).toBeNull();

    await cache.set("/acme/demo", appPage() as never);
    const { wrapped } = tagCacheFor();
    await wrapped.writeTags(["_N_T_/acme/demo"]);
    expect(held.size).toBe(0);
    expect(await ask("/acme/demo")).toBeNull();
  });

  it("answers from the entry the server hands over, and keeps it", async () => {
    const response = await answerFromEntry(
      "/acme/demo",
      entryResponse({ value: appPage(), lastModified: Date.now() - 100_000 }),
      env,
      ctx,
      "no-build-id",
    );
    expect(await response!.text()).toBe("<!DOCTYPE html><p>hello</p>");
    expect(Object.fromEntries(response!.headers)).toEqual({
      "cache-control": "s-maxage=200, stale-while-revalidate=2592000",
      "content-type": "text/html; charset=utf-8",
      etag: '"d3700297557844f664c6d740fa566557"',
      vary: "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url",
      "x-nextjs-stale-time": "300",
      "x-opennext-cache": "HIT",
    });
    await Promise.all(waiting);
    // All forms (entry, HTML, RSC) are here now: the next request is answered locally.
    expect(held.size).toBe(3);
    expect(await ask("/acme/demo")).not.toBeNull();
  });

  it("answers a navigation and a prefetched segment from the entry the server hands over", async () => {
    const fromEntry = (options: Parameters<typeof answerFromEntry>[5]) =>
      answerFromEntry(
        "/acme/demo",
        entryResponse({
          value: appPage({ segmentData: { "/_tree": "0:tree", "/empty": "" } }),
          lastModified: Date.now() - 100_000,
        }),
        env,
        ctx,
        "no-build-id",
        options,
      );
    const common = {
      "cache-control": "s-maxage=200, stale-while-revalidate=2592000",
      "content-type": "text/x-component",
      vary: "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url",
      "x-nextjs-stale-time": "300",
      "x-opennext-cache": "HIT",
    };
    const etag = (body: string) =>
      `"${createHash("md5").update(body).digest("hex")}"`;
    const rsc = await fromEntry({ kind: "rsc" });
    expect(await rsc!.text()).toBe("0:{}");
    expect(Object.fromEntries(rsc!.headers)).toEqual({
      ...common,
      etag: etag("0:{}"),
    });
    for (const [segment, body] of [
      ["/_tree", "0:tree"],
      ["/empty", ""],
    ] as const) {
      const answer = await fromEntry({ kind: "segment", segment });
      expect(await answer!.text()).toBe(body);
      expect(Object.fromEntries(answer!.headers)).toEqual({
        ...common,
        etag: etag(body),
        "x-nextjs-postponed": "2",
        "x-nextjs-prerender": "1",
      });
    }
    // Nothing of an object's own but its segments.
    for (const segment of ["/missing", "toString", undefined])
      expect(await fromEntry({ kind: "segment", segment })).toBeNull();
  });

  it.each([
    ["a route answer", { type: "route", body: "x", html: undefined }],
    ["a page past its lifetime", { revalidate: 50 }],
  ])(
    "keeps %s the server hands over but leaves the answer to the routing layer",
    async (_name, overrides) => {
      const response = await answerFromEntry(
        "/acme/demo",
        entryResponse({
          value: appPage(overrides),
          lastModified: Date.now() - 100_000,
        }),
        env,
        ctx,
        "no-build-id",
      );
      expect(response).toBeNull();
      await Promise.all(waiting);
      expect(held.size).toBeGreaterThan(0);
    },
  );

  it("answers nothing from something that is not an entry", async () => {
    expect(
      await answerFromEntry(
        "/acme/demo",
        new Response("<html>"),
        env,
        ctx,
        "no-build-id",
      ),
    ).toBeNull();
  });

  it("leaves a page past its lifetime to the routing layer, which queues its re-render", async () => {
    await hold("/acme/demo", appPage());
    vi.advanceTimersByTime(298_000);
    expect(await ask("/acme/demo")).not.toBeNull();
    // OpenNext calls a page stale from its last second on.
    vi.advanceTimersByTime(1_000);
    expect(await ask("/acme/demo")).toBeNull();
  });

  it("answers a page past its lifetime stale when it can restart its render, and follows the new render", async () => {
    const asked: Request[] = [];
    let restarts = 0;
    let rendered = false;
    let heldAt = 0;
    const bound = {
      ...env,
      SERVER: {
        fetch: async (sent: Request) => {
          asked.push(sent);
          return entryResponse(
            rendered
              ? {
                  value: appPage({ html: "<p>new</p>" }),
                  lastModified: Date.now(),
                }
              : { value: appPage(), lastModified: heldAt },
          );
        },
      },
    };
    const get = () => {
      const url = new URL("/acme/stale", "https://gitdiagram.com");
      return fromCopy(
        new Request(url),
        url,
        bound,
        ctx,
        "no-build-id",
        async () => void restarts++,
      );
    };
    heldAt = Date.now();
    await hold("/acme/stale", appPage());
    vi.advanceTimersByTime(400_000);
    const stale = await get();
    expect(await stale!.text()).toContain("hello");
    expect(stale!.headers.get("cache-control")).toBe(
      "s-maxage=1, stale-while-revalidate=2592000",
    );
    expect(stale!.headers.get("x-opennext-cache")).toBe("STALE");
    // Asked for once, however many visitors come meanwhile.
    expect((await get())!.headers.get("x-opennext-cache")).toBe("STALE");
    // The clock moves on while real work (the entry's decompression) lands.
    // Only while a timer waits: on a busy machine decompression takes many
    // turns, and a fixed number of clock steps ran out first and left the
    // next look unfired (CI timed out on it from 2026-10-06 to 10-30).
    const until = async (done: () => boolean) => {
      for (let turn = 0; turn < 100_000 && !done(); turn++) {
        if (vi.getTimerCount() > 0) await vi.advanceTimersByTimeAsync(100);
        await new Promise((resolve) => realImmediate(resolve));
      }
    };
    await until(() => asked.length === 1);
    expect(restarts).toBe(1);
    expect(asked).toHaveLength(1);
    // The render lands; the next look takes it.
    rendered = true;
    await until(() => asked.length === 2);
    await Promise.all(waiting);
    expect(asked).toHaveLength(2);
    const fresh = await get();
    expect(await fresh!.text()).toBe("<p>new</p>");
    expect(fresh!.headers.get("x-opennext-cache")).toBe("HIT");
    expect(restarts).toBe(1);
    // Real decompression between timer steps: slow on a busy machine (it
    // timed out in CI on 2026-10-06), so it gets more than the default 5 s.
  }, 20_000);

  it("rechecks an old copy with the server after answering from it", async () => {
    const asked: Request[] = [];
    let answer = () =>
      entryResponse({
        value: appPage({ html: "<p>new</p>" }),
        lastModified: Date.now(),
      });
    const bound = {
      ...env,
      SERVER: {
        fetch: async (sent: Request) => {
          asked.push(sent);
          return answer();
        },
      },
    };
    const get = (path: string) => {
      const url = new URL(path, "https://gitdiagram.com");
      return fromCopy(new Request(url), url, bound, ctx, "no-build-id");
    };
    await hold("/acme/demo", appPage());
    vi.advanceTimersByTime(20_000);
    await get("/acme/demo");
    expect(asked).toHaveLength(0);

    vi.advanceTimersByTime(11_000);
    expect(await (await get("/acme/demo"))!.text()).toContain("hello");
    await Promise.all(waiting);
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!.url).searchParams.get("fresh")).toBe("1");
    expect(await (await get("/acme/demo"))!.text()).toBe("<p>new</p>");

    // Revalidated: the copy goes, and the next request takes the long way.
    vi.advanceTimersByTime(31_000);
    answer = () => new Response(null, { status: 404 });
    await get("/acme/demo");
    await Promise.all(waiting);
    expect(await get("/acme/demo")).toBeNull();
  });
});

describe("edgePageRequest", () => {
  const key = (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "https://gitdiagram.com");
    return edgePageRequest(new Request(url, init), url)?.key ?? null;
  };

  it("is the page's cache key for a plain GET", () => {
    expect(key("/")).toBe("/index");
    expect(key("/videos/")).toBe("/videos");
    expect(key("/vercel/next.js?utm_source=x")).toBe("/vercel/next.js");
  });

  it("is null for anything the routing layer must see", () => {
    expect(key("/acme/demo", { method: "HEAD" })).toBeNull();
    expect(key("/acme/de%6Do")).toBeNull();
    expect(key("/api/video")).toBeNull();
    expect(key("/sitemap/0.xml")).toBeNull();
    expect(key("/sitemap-12.xml")).toBeNull();
  });
});

describe("route-scoped cache keys, RSC edge serving, and Early Hints", () => {
  const manifest: RouteCacheManifest = {
    staticRoutes: {
      "/": {
        key: "/route-cache/APP_PAGE/homehash/$/index",
        revalidate: 300,
      },
      "/videos": {
        key: "/route-cache/APP_PAGE/videoshash/$/videos",
        revalidate: 300,
      },
      "/compare/deepwiki": {
        key: "/route-cache/APP_PAGE/comparehash/$/compare/deepwiki",
        revalidate: 21600,
      },
    },
    nonPrerenderedStatic: ["/browse", "/admin"],
    dynamicRoutes: [
      { regex: "^/out/([^/]+?)(?:/)?$", prefix: null },
      { regex: "^/compare/([^/]+?)(?:/)?$", prefix: null },
      {
        regex: "^/([^/]+?)/([^/]+?)(?:/)?$",
        prefix: "/route-cache/APP_PAGE/repohash/$",
      },
      {
        regex: "^/([^/]+?)/([^/]+?)/video(?:/)?$",
        prefix: "/route-cache/APP_PAGE/watchhash/$",
      },
    ],
  };

  it("resolves OpenNext 1.20+ route-cache keys and blocks non-ISR routes from matching catch-alls", () => {
    expect(resolveRouteCacheEntry("/", manifest)).toEqual({
      key: "/route-cache/APP_PAGE/homehash/$/index",
      revalidate: 300,
    });
    expect(resolveRouteCacheEntry("/pallets/flask", manifest)).toEqual({
      key: "/route-cache/APP_PAGE/repohash/$/pallets/flask",
    });
    expect(resolveRouteCacheEntry("/pallets/flask/video/", manifest)).toEqual({
      key: "/route-cache/APP_PAGE/watchhash/$/pallets/flask/video",
    });
    // Non-prerendered static and non-ISR dynamic routes never fall through to /[username]/[repo].
    expect(resolveRouteCacheEntry("/browse", manifest)).toBeNull();
    expect(resolveRouteCacheEntry("/out/sent", manifest)).toBeNull();
    expect(resolveRouteCacheEntry("/compare/unknown", manifest)).toBeNull();
    expect(resolveRouteCacheEntry("/compare/deepwiki", manifest)).toEqual({
      key: "/route-cache/APP_PAGE/comparehash/$/compare/deepwiki",
      revalidate: 21600,
    });
  });

  it("serves prerendered pages with revalidate:undefined, RSC payloads, segment prefetches, and Early Hints Link headers", async () => {
    setRouteCache(manifest);
    const html =
      '<!DOCTYPE html><html><head><link rel="preload" href="/_next/static/media/archivo.woff2" as="font" crossorigin="" type="font/woff2"/><link rel="stylesheet" href="/_next/static/chunks/app.css"/><link rel="stylesheet" href="https://evil.example/x.css"/></head><body>hi</body></html>';
    const cache = withColoCache(fakeStore({}));
    await cache.set("/route-cache/APP_PAGE/homehash/$/index", {
      type: "app",
      html,
      rsc: '0:["$","html"]',
      segmentData: { "/_tree": "0:tree", "/__PAGE__": "0:page" },
      meta: { headers: { "x-next-cache-tags": "_N_T_/,_N_T_/index" } },
    } as never);

    const ctx = { waitUntil: () => undefined };
    const env = {
      CRON_SECRET: "s3cret",
      SITE_ORIGIN: "https://gitdiagram.com",
    };

    // HTML request gets Early Hints Link header (only safe /_next/static URLs).
    const homeUrl = new URL("https://gitdiagram.com/");
    const htmlRes = await fromCopy(
      new Request(homeUrl),
      homeUrl,
      env,
      ctx,
      "no-build-id",
      undefined,
      { routeCache: manifest },
    );
    expect(htmlRes?.status).toBe(200);
    expect(htmlRes?.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(htmlRes?.headers.get("link")).toBe(
      "</_next/static/media/archivo.woff2>; rel=preload; as=font; crossorigin; type=font/woff2, </_next/static/chunks/app.css>; rel=preload; as=style",
    );

    // RSC navigation served directly from edge cache without Link header.
    const rscRes = await fromCopy(
      new Request(homeUrl, { headers: { rsc: "1" } }),
      homeUrl,
      env,
      ctx,
      "no-build-id",
      undefined,
      { routeCache: manifest },
    );
    expect(rscRes?.status).toBe(200);
    expect(rscRes?.headers.get("content-type")).toBe("text/x-component");
    expect(rscRes?.headers.get("link")).toBeNull();
    expect(await rscRes?.text()).toBe('0:["$","html"]');

    // Segment prefetch served directly from edge cache with Next prerender headers.
    const segRes = await fromCopy(
      new Request(homeUrl, {
        headers: { rsc: "1", "next-router-segment-prefetch": "/_tree" },
      }),
      homeUrl,
      env,
      ctx,
      "no-build-id",
      undefined,
      { routeCache: manifest },
    );
    expect(segRes?.status).toBe(200);
    expect(segRes?.headers.get("content-type")).toBe("text/x-component");
    expect(segRes?.headers.get("x-nextjs-prerender")).toBe("1");
    expect(segRes?.headers.get("x-nextjs-postponed")).toBe("2");
    expect(await segRes?.text()).toBe("0:tree");

    // Missing segment falls through to routing layer.
    const missingSeg = await fromCopy(
      new Request(homeUrl, {
        headers: { rsc: "1", "next-router-segment-prefetch": "/_missing" },
      }),
      homeUrl,
      env,
      ctx,
      "no-build-id",
      undefined,
      { routeCache: manifest },
    );
    expect(missingSeg).toBeNull();

    // revalidatePath drops the route-scoped key and all ready copies.
    const innerTagCache = {
      name: "fake",
      getLastRevalidated: async () => 0,
      writeTags: async () => undefined,
      hasBeenRevalidated: async () => false,
      isStale: async () => false,
    } as unknown as NextModeTagCache;
    const purged = withColoPurge(innerTagCache);
    await purged.writeTags(["_N_T_/"]);
    expect(held.size).toBe(0);
  });

  it("warms the local colo copy from the placed server after a cold render", async () => {
    const key = "/route-cache/APP_PAGE/homehash/$/index";
    const storedEntry = {
      value: {
        type: "app",
        html: "<!doctype html><html><body>warmed</body></html>",
        rsc: '0:["warmed"]',
        meta: { status: 200, headers: { "x-nextjs-cache": "HIT" } },
        revalidate: undefined,
      } as never,
      lastModified: Date.now(),
    };
    const serverEnv = {
      CRON_SECRET: "s3cret",
      SITE_ORIGIN: "https://gitdiagram.com",
      SERVER: {
        fetch: vi.fn(async () => entryResponse(storedEntry)),
      },
    };
    const waiting: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (work: Promise<unknown>) => void waiting.push(work),
    };

    await warmCopyFromServer(key, serverEnv, "no-build-id", 300);
    expect(serverEnv.SERVER.fetch).toHaveBeenCalledTimes(1);

    const homeUrl = new URL("https://gitdiagram.com/");
    const res = await fromCopy(
      new Request(homeUrl),
      homeUrl,
      serverEnv,
      ctx,
      "no-build-id",
      undefined,
      { routeCache: manifest },
    );
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe(
      "<!doctype html><html><body>warmed</body></html>",
    );
  });
});

function createFakeKv() {
  const store = new Map<
    string,
    { value: Uint8Array; metadata: unknown; expirationTtl?: number }
  >();
  const getWithMetadata = vi.fn(async (key: string) => {
    const entry = store.get(key);
    if (!entry) return { value: null, metadata: null };
    const copy = new Uint8Array(entry.value).buffer;
    return { value: copy, metadata: entry.metadata };
  });
  const put = vi.fn(
    async (
      key: string,
      value: ArrayBuffer | ArrayBufferView | string,
      options?: { expirationTtl?: number; metadata?: unknown },
    ) => {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value.slice(0))
            : new Uint8Array(
                value.buffer.slice(
                  value.byteOffset,
                  value.byteOffset + value.byteLength,
                ),
              );
      store.set(key, {
        value: bytes,
        metadata: options?.metadata ?? null,
        expirationTtl: options?.expirationTtl,
      });
    },
  );
  const del = vi.fn(async (key: string) => {
    store.delete(key);
  });
  return {
    store,
    getWithMetadata: getWithMetadata as KvNamespace["getWithMetadata"] &
      typeof getWithMetadata,
    put,
    delete: del,
  };
}

describe("pre-compressed serving and global Workers KV second tier", () => {
  it("parses Accept-Encoding for gzip cleanly", () => {
    expect(acceptsGzip("gzip, deflate, br, zstd")).toBe(true);
    expect(acceptsGzip("br, gzip;q=0.5")).toBe(true);
    expect(acceptsGzip("*")).toBe(true);
    expect(acceptsGzip("gzip;q=0, br")).toBe(false);
    expect(acceptsGzip("gzip;q=0, *")).toBe(false);
    expect(acceptsGzip("identity")).toBe(false);
    expect(acceptsGzip(null)).toBe(false);
  });

  it("writes pre-compressed HTML, RSC, and segments to KV on render and serves them on a cold colo miss", async () => {
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const store = fakeStore({});
    const cache = withColoCache(store);
    const html =
      '<!doctype html><html><head><link rel="preload" href="/_next/static/media/f.woff2" as="font"></head><body><h1>hello kv</h1></body></html>';
    await cache.set("/acme/demo", {
      type: "app",
      html,
      rsc: '0:["kv-rsc"]',
      segmentData: { "/_tree": '0:["kv-tree"]' },
      revalidate: 21600,
      meta: {
        status: 200,
        headers: {
          "x-nextjs-stale-time": "300",
          "x-next-cache-tags": "_N_T_/acme/demo",
        },
      },
    } as never);
    await settle();
    expect(kv.store.size).toBe(1);
    expect(kv.put).toHaveBeenCalledTimes(1);

    // Simulate a completely cold Cloudflare location: empty Cache API.
    held.clear();
    const tiers: Array<[string, number]> = [];
    const waiting: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (work: Promise<unknown>) => void waiting.push(work),
    };
    const url = new URL("https://gitdiagram.com/acme/demo");

    // 1. Gzip-accepting browser hits KV and gets pre-compressed bytes directly.
    const gzRes = await fromCopy(
      new Request(url, { headers: { "accept-encoding": "gzip, deflate, br" } }),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
      undefined,
      { onTier: (tier, dur) => tiers.push([tier, dur]) },
    );
    expect(gzRes).not.toBeNull();
    expect(gzRes!.headers.get("content-encoding")).toBe("gzip");
    expect(gzRes!.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(gzRes!.headers.get("vary")).toContain("Accept-Encoding");
    expect(gzRes!.headers.get("link")).toContain("/_next/static/media/f.woff2");
    expect(isManualEncodedResponse(gzRes!)).toBe(true);
    const rawGz = Buffer.from(await gzRes!.arrayBuffer());
    expect(gunzipSync(rawGz).toString("utf8")).toBe(html);
    expect(tiers[0]?.[0]).toBe("kv");

    // Background promotion populated local colo Cache API; next request hits colo, not KV.
    await Promise.all(waiting.splice(0));
    kv.getWithMetadata.mockClear();
    const coloRes = await fromCopy(
      new Request(url, { headers: { "accept-encoding": "gzip" } }),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
      undefined,
      { onTier: (tier, dur) => tiers.push([tier, dur]) },
    );
    expect(kv.getWithMetadata).not.toHaveBeenCalled();
    expect(tiers[1]?.[0]).toBe("colo");
    expect(
      gunzipSync(Buffer.from(await coloRes!.arrayBuffer())).toString("utf8"),
    ).toBe(html);

    // 2. Cold colo RSC + segment prefetch hits KV cleanly.
    held.clear();
    const rscRes = await fromCopy(
      new Request(url, {
        headers: { rsc: "1", "accept-encoding": "gzip" },
      }),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
    );
    expect(rscRes!.headers.get("content-type")).toBe("text/x-component");
    expect(rscRes!.headers.get("content-encoding")).toBe("gzip");
    expect(rscRes!.headers.get("etag")).toBe(
      `"${createHash("md5").update('0:["kv-rsc"]').digest("hex")}"`,
    );
    expect(rscRes!.headers.get("link")).toBeNull();
    expect(
      gunzipSync(Buffer.from(await rscRes!.arrayBuffer())).toString("utf8"),
    ).toBe('0:["kv-rsc"]');

    const segRes = await fromCopy(
      new Request(url, {
        headers: { rsc: "1", "next-router-segment-prefetch": "/_tree" },
      }),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
    );
    expect(segRes!.headers.get("content-type")).toBe("text/x-component");
    expect(segRes!.headers.get("x-nextjs-prerender")).toBe("1");
    expect(await segRes!.text()).toBe('0:["kv-tree"]');

    // 3. Non-gzip client gets transparently decompressed HTML.
    held.clear();
    const plainRes = await fromCopy(
      new Request(url),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
    );
    expect(plainRes!.headers.get("content-encoding")).toBeNull();
    expect(isManualEncodedResponse(plainRes!)).toBe(false);
    expect(await plainRes!.text()).toBe(html);
  });

  it("cannot return old navigation bytes after an HTML-only replacement", async () => {
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const cache = withColoCache(fakeStore({}));
    const page = {
      type: "app",
      html: "<p>one</p>",
      revalidate: 300,
      meta: { status: 200 },
    };
    await cache.set("/acme/demo", {
      ...page,
      rsc: "old",
      segmentData: { "/_tree": "old segment" },
    } as never);
    await settle();
    vi.advanceTimersByTime(2000);
    await cache.set("/acme/demo", { ...page, html: "<p>two</p>" } as never);
    await settle();
    expect(kv.put).toHaveBeenCalledTimes(2);
    expect(kv.store.size).toBe(1);
    held.clear();
    const url = new URL("https://gitdiagram.com/acme/demo");
    for (const headers of [
      new Headers({ rsc: "1" }),
      new Headers({ rsc: "1", "next-router-segment-prefetch": "/_tree" }),
    ]) {
      const res = await fromCopy(
        new Request(url, { headers }),
        url,
        { PAGE_CACHE_KV: kv },
        request.ctx,
        "no-build-id",
      );
      expect(res).toBeNull();
    }
    expect(held.size).toBe(0);
  });

  it("falls back without serving or promoting a truncated KV page", async () => {
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const cache = withColoCache(fakeStore({}));
    await cache.set("/acme/demo", {
      type: "app",
      html: "<p>one</p>",
      rsc: "data",
      revalidate: 300,
      meta: { status: 200 },
    } as never);
    await settle();
    const stored = [...kv.store.values()][0]!;
    stored.value = stored.value.slice(0, -1);
    held.clear();
    const url = new URL("https://gitdiagram.com/acme/demo");
    expect(
      await fromCopy(
        new Request(url),
        url,
        { PAGE_CACHE_KV: kv },
        request.ctx,
        "no-build-id",
      ),
    ).toBeNull();
    await settle();
    expect(held.size).toBe(0);
  });

  it("ignores an unpropagated pre-purge KV copy in the regenerating colo after revalidatePath", async () => {
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const cache = withColoCache(fakeStore({}));
    await cache.set("/acme/demo", {
      type: "app",
      html: "<!doctype html><p>v1</p>",
      revalidate: 300,
      meta: {
        status: 200,
        headers: { "x-next-cache-tags": "_N_T_/acme/demo" },
      },
    } as never);
    await settle();
    const savedKvEntry = [...kv.store.entries()][0]!;

    vi.advanceTimersByTime(5_000);
    const innerTagCache = {
      name: "fake",
      getLastRevalidated: async () => 0,
      writeTags: async () => undefined,
      hasBeenRevalidated: async () => false,
      isStale: async () => false,
    } as unknown as NextModeTagCache;
    await withColoPurge(innerTagCache).writeTags(["_N_T_/acme/demo"]);
    // One purge covers every variant.
    expect(kv.delete).toHaveBeenCalledTimes(1);

    // Simulate eventual consistency: the edge PoP still sees the pre-purge KV
    // value cached for 60s, even though KV.delete ran.
    kv.store.set(savedKvEntry[0], savedKvEntry[1]);
    const url = new URL("https://gitdiagram.com/acme/demo");
    const waiting: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (work: Promise<unknown>) => void waiting.push(work),
    };
    const afterPurge = await fromCopy(
      new Request(url, { headers: { "accept-encoding": "gzip" } }),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
    );
    // Must miss so the regenerating visitor gets a fresh render immediately!
    expect(afterPurge).toBeNull();

    // Once a newer render lands in KV (lm > purgedAt), KV is accepted again.
    vi.advanceTimersByTime(1_000);
    await cache.set("/acme/demo", {
      type: "app",
      html: "<!doctype html><p>v2</p>",
      revalidate: 300,
      meta: {
        status: 200,
        headers: { "x-next-cache-tags": "_N_T_/acme/demo" },
      },
    } as never);
    await settle();
    const afterFresh = await fromCopy(
      new Request(url),
      url,
      { PAGE_CACHE_KV: kv },
      ctx,
      "no-build-id",
    );
    expect(await afterFresh?.text()).toBe("<!doctype html><p>v2</p>");
  });

  it("purges a page's HTML, navigation and segments alike, and drops all of them when it turns personal", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const cache = withColoCache(fakeStore({}));
    const value = (headers: Record<string, string> = {}) =>
      ({
        type: "app",
        html: "<p>v1</p>",
        rsc: "0:{}",
        segmentData: { "/_tree": "0:tree" },
        revalidate: 300,
        meta: {
          status: 200,
          headers: { "x-next-cache-tags": "_N_T_/acme/demo", ...headers },
        },
      }) as never;
    await cache.set("/acme/demo", value());
    await settle();
    const [address, entry] = [...kv.store.entries()][0]!;
    const url = new URL("https://gitdiagram.com/acme/demo");
    const kinds = [
      {},
      { rsc: "1" },
      { rsc: "1", "next-router-segment-prefetch": "/_tree" },
    ] as Record<string, string>[];
    const answers = () =>
      Promise.all(
        kinds.map((headers) =>
          fromCopy(
            new Request(url, { headers }),
            url,
            { PAGE_CACHE_KV: kv },
            { waitUntil: () => undefined },
            "no-build-id",
          ),
        ),
      );
    expect((await answers()).every(Boolean)).toBe(true);

    // KV still shows the old page: no form of it is answered here.
    vi.advanceTimersByTime(5_000);
    await cache.delete("/acme/demo");
    kv.store.set(address, entry);
    expect(await answers()).toEqual([null, null, null]);

    await cache.set("/acme/demo", value());
    await cache.set("/acme/demo", value({ "set-cookie": "session=abc" }));
    await settle();
    expect([...held.keys()].filter((at) => !at.endsWith(".kv"))).toEqual([]);
  });

  it("logs and falls through when KV read fails, and never stores 404 pages in KV", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const cache = withColoCache(fakeStore({}));
    await cache.set("/acme/missing", {
      type: "app",
      html: "<h1>Not Found</h1>",
      revalidate: 300,
      meta: { status: 404, headers: {} },
    } as never);
    await settle();
    expect(kv.store.size).toBe(0);

    kv.getWithMetadata.mockRejectedValueOnce(new Error("kv timeout"));
    const url = new URL("https://gitdiagram.com/acme/demo");
    const res = await fromCopy(
      new Request(url),
      url,
      { PAGE_CACHE_KV: kv },
      { waitUntil: () => undefined },
      "no-build-id",
    );
    expect(res).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('"event":"edge.kv_read_failed"'),
    );
  });

  it("hashes keys over KV's 512-byte limit instead of failing", async () => {
    const longKey = `/route-cache/APP_PAGE/${"a".repeat(600)}`;
    const k = await kvPageKey(longKey, {
      prefix: "incremental-cache",
      build: "b1",
    });
    expect(new TextEncoder().encode(k).byteLength).toBeLessThanOrEqual(512);
    expect(k).toContain(":md5:");
  });
});

describe("review fixes: what is shared, what is purged, how it is encoded", () => {
  const appValue = (headers: Record<string, unknown> = {}) => ({
    type: "app",
    html: "<!DOCTYPE html><p>hello</p>",
    rsc: "0:{}",
    revalidate: 300,
    meta: {
      status: 200,
      headers: { "x-next-cache-tags": "_N_T_/acme/demo", ...headers },
    },
  });

  it("never copies a page that sets a cookie or is private, to a location or KV", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    for (const headers of [
      { "set-cookie": "session=abc; Path=/" },
      { "Set-Cookie": ["a=1", "b=2"] },
      { "cache-control": "private, max-age=0" },
      { "Cache-Control": "no-store" },
    ]) {
      held.clear();
      kv.store.clear();
      const entries: Record<string, { value: unknown; lastModified: number }> =
        {};
      const cache = withColoCache(fakeStore(entries));
      await cache.set("/acme/demo", appValue(headers) as never);
      await settle();
      // Only the note that KV has nothing of it.
      const copies = () => [...held.keys()].filter((at) => !at.endsWith(".kv"));
      expect(copies(), JSON.stringify(headers)).toEqual([]);
      expect(kv.put).not.toHaveBeenCalled();
      // Read back from R2: still no copy, and no other location gets it.
      await cache.get("/acme/demo");
      await settle();
      expect(copies()).toEqual([]);
      expect(await cache.entryForLocation("/acme/demo", false)).toEqual({
        absent: "missing",
      });
    }
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("colo_cache.personal_entry_not_shared"),
    );
  });

  it("refuses a KV copy carrying a cookie: not answered, not promoted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const kv = createFakeKv();
    const where = { prefix: "incremental-cache", build: "no-build-id" };
    kv.store.set(await kvPageKey("/acme/demo", where), {
      value: new Uint8Array(gzipSync("<p>someone's page</p>")),
      metadata: {
        v: 2,
        enc: "gzip",
        lm: Date.now(),
        wa: Date.now(),
        rv: "300",
        hd: { "set-cookie": "session=abc" },
      },
    });
    const waiting: Promise<unknown>[] = [];
    const url = new URL("https://gitdiagram.com/acme/demo");
    const answer = await fromCopy(
      new Request(url),
      url,
      { PAGE_CACHE_KV: kv },
      { waitUntil: (work) => void waiting.push(work) },
      "no-build-id",
    );
    await Promise.all(waiting);
    expect(answer).toBeNull();
    expect(held.size).toBe(0);
  });

  it("answers a page's RSC to a static prefetch, never to a runtime prefetch mode", () => {
    const target = (headers: Record<string, string>) => {
      const url = new URL("https://gitdiagram.com/acme/demo");
      return edgePageRequest(new Request(url, { headers }), url)?.kind ?? null;
    };
    expect(target({ rsc: "1" })).toBe("rsc");
    expect(target({ rsc: "1", "next-router-prefetch": "1" })).toBe("rsc");
    for (const mode of ["2", "3", "4"])
      expect(target({ rsc: "1", "next-router-prefetch": mode })).toBeNull();
    expect(target({ rsc: "1", "next-hmr-refresh": "1" })).toBeNull();
  });

  it("negotiates gzip on the visitor's own Accept-Encoding and always varies on it", async () => {
    const gz = gzipSync("<p>hi</p>");
    const visitor = (cfAccepts: string | undefined, header: string) => {
      const request = new Request("https://gitdiagram.com/", {
        headers: { "accept-encoding": header },
      });
      if (cfAccepts !== undefined)
        Object.defineProperty(request, "cf", {
          value: { clientAcceptEncoding: cfAccepts },
        });
      return request;
    };
    // Cloudflare rewrote the header to what it can encode; the visitor's
    // browser only takes identity.
    const plain = responseFromGzip(
      visitor("identity", "gzip, br"),
      gz,
      new Headers(),
    );
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.headers.get("vary")).toBe("Accept-Encoding");
    expect(await plain.text()).toBe("<p>hi</p>");

    const zipped = responseFromGzip(
      visitor("gzip, deflate", "br"),
      gz,
      new Headers({ vary: "RSC" }),
    );
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(zipped.headers.get("vary")).toBe("RSC, Accept-Encoding");

    // No `cf` (tests, a Worker calling itself): the header decides.
    const header = responseFromGzip(
      visitor(undefined, "gzip"),
      gz,
      new Headers(),
    );
    expect(header.headers.get("content-encoding")).toBe("gzip");
  });

  it("keeps the global copy when R2 has nothing for a page; drops it when the page was revalidated", async () => {
    const kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    const entries: Record<string, { value: unknown; lastModified: number }> = {
      "/acme/demo": { value: appValue(), lastModified: Date.now() },
    };
    const cache = withColoCache(fakeStore(entries));
    await cache.get("/acme/demo");
    await settle();
    expect(kv.store.size).toBeGreaterThan(0);

    // A cold miss or a failed read: only this location's copy goes.
    delete entries["/acme/demo"];
    vi.advanceTimersByTime(31_000);
    expect(await cache.entryForLocation("/acme/demo", true)).toEqual({
      absent: "missing",
    });
    await settle();
    expect(kv.delete).not.toHaveBeenCalled();
    expect(kv.store.size).toBeGreaterThan(0);

    // A revalidation: every copy goes, KV's too.
    entries["/acme/demo"] = { value: appValue(), lastModified: Date.now() };
    judge.revalidated = true;
    expect(await cache.entryForLocation("/acme/demo", true)).toEqual({
      absent: "invalidated",
    });
    await settle();
    expect(kv.delete).toHaveBeenCalled();
    expect(kv.store.size).toBe(0);
  });

  it("at the edge, deletes KV copies only when the server says the page was revalidated", async () => {
    const kv = createFakeKv();
    const where = { prefix: "incremental-cache", build: "no-build-id" };
    const writtenAt = Date.now();
    const seed = async () =>
      kv.store.set(await kvPageKey("/acme/demo", where), {
        value: new Uint8Array(gzipSync("<p>hello</p>")),
        metadata: {
          v: 2,
          enc: "gzip",
          lm: writtenAt,
          wa: writtenAt,
          rv: "3000",
        },
      });
    let absent: string | null = "missing";
    const env = {
      PAGE_CACHE_KV: kv,
      CRON_SECRET: "s3cret",
      SERVER: {
        fetch: async () =>
          absent === "missing" || absent === "invalidated"
            ? entryAbsentResponse({ absent })
            : new Response(null, { status: 404 }),
      },
    };
    const ask = async () => {
      const waiting: Promise<unknown>[] = [];
      const url = new URL("https://gitdiagram.com/acme/demo");
      const answer = await fromCopy(
        new Request(url),
        url,
        env,
        { waitUntil: (work) => void waiting.push(work) },
        "no-build-id",
      );
      while (waiting.length) await Promise.all(waiting.splice(0));
      return answer;
    };
    await seed();
    vi.advanceTimersByTime(31_000);
    // Missing (or an older server without the header): the KV copy stays.
    for (const header of ["missing", null]) {
      absent = header;
      held.clear();
      expect(await ask()).not.toBeNull();
      expect(kv.delete).not.toHaveBeenCalled();
    }
    // Revalidated: the KV copy goes.
    absent = "invalidated";
    held.clear();
    expect(await ask()).not.toBeNull();
    expect(kv.delete).toHaveBeenCalled();
    expect(kv.store.size).toBe(0);
  });
});

describe("a page KV already has is not written there again", () => {
  const KEY = "/acme/demo";
  const DAY = 24 * 60 * 60 * 1000;
  const appPage = (html: string) =>
    ({
      type: "app",
      html,
      rsc: `0:${JSON.stringify(html)}`,
      segmentData: { "/_tree": "0:{}" },
      revalidate: 21_600,
      meta: {
        status: 200,
        headers: { "x-next-cache-tags": "_N_T_/acme/demo" },
      },
    }) as never;

  let kv: ReturnType<typeof createFakeKv>;
  let entries: Record<string, { value: unknown; lastModified: number }>;

  beforeEach(() => {
    kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
    entries = {};
  });

  /** The page cache in an isolate that has served nothing yet. */
  const newIsolate = async () => {
    vi.resetModules();
    const fresh = await import("./colo-cache");
    fresh.setRequestContext(() => request);
    return fresh.withColoCache(fakeStore(entries));
  };

  /** Rendered here; R2 took it 300 ms before the copy was stamped. */
  const render = async (html: string) => {
    await (await newIsolate()).set(KEY, appPage(html));
    entries[KEY]!.lastModified -= 300;
    await settle();
  };

  const recheckInNewIsolate = async (after = 31_000) => {
    vi.advanceTimersByTime(after);
    await (await newIsolate()).get(KEY);
    await settle();
  };

  const htmlInKv = async () => {
    const { value, metadata } = await kv.getWithMetadata(await kvPageKey(KEY));
    const { parts } = metadata as { parts: [number, number, number] };
    return gunzipSync(new Uint8Array(value!, 0, parts[0])).toString("utf8");
  };

  it("by rechecks, R2 reads or other locations' questions in new isolates", async () => {
    await render("one");
    expect(kv.put).toHaveBeenCalledTimes(1);

    // Another location asks while the copy here is trusted.
    expect(
      isCurrentEntry(await (await newIsolate()).entryForLocation(KEY, false)),
    ).toBe(true);
    await settle();
    await recheckInNewIsolate();
    await recheckInNewIsolate();
    // The copy was evicted: the page comes from R2.
    for (const at of held.keys()) if (at.endsWith(".cache")) held.delete(at);
    await recheckInNewIsolate();
    // The copy now carries R2's time.
    await (await newIsolate()).entryForLocation(KEY, false);
    await settle();
    expect(kv.put).toHaveBeenCalledTimes(1);
  });

  it("but a new render is, two seconds later or with the same HTML", async () => {
    await render("one");
    // Rendered in another location, whose KV write was lost.
    vi.advanceTimersByTime(2_000);
    entries[KEY] = { value: appPage("two"), lastModified: Date.now() };
    await recheckInNewIsolate();
    expect(await htmlInKv()).toBe("two");
    expect(kv.put).toHaveBeenCalledTimes(2);

    // The same HTML with a new lifetime: KV's old one would run out.
    vi.advanceTimersByTime(21_600_000);
    entries[KEY] = { value: appPage("two"), lastModified: Date.now() };
    await recheckInNewIsolate();
    await recheckInNewIsolate();
    expect(kv.put).toHaveBeenCalledTimes(3);
  });

  it("a write KV refused is repeated by the next recheck, then no more", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    kv.put.mockRejectedValueOnce(new Error("429 Too Many Requests"));
    await render("one");
    expect(kv.store.size).toBe(0);
    await recheckInNewIsolate();
    expect(await htmlInKv()).toBe("one");
    await recheckInNewIsolate();
    expect(kv.put).toHaveBeenCalledTimes(2);
  });

  it("a page in use is renewed at half its life in KV, not before", async () => {
    await render("one");
    const { expirationTtl } = [...kv.store.values()][0]!;
    const half = (expirationTtl! * 1000) / 2;
    await recheckInNewIsolate(half - DAY / 2);
    expect(kv.put).toHaveBeenCalledTimes(1);
    await recheckInNewIsolate(DAY / 2);
    expect(kv.put).toHaveBeenCalledTimes(2);
    await recheckInNewIsolate();
    expect(kv.put).toHaveBeenCalledTimes(2);
  });

  it("a copy from before this was remembered is written once", async () => {
    await render("one");
    for (const at of held.keys()) if (at.endsWith(".kv")) held.delete(at);
    await recheckInNewIsolate();
    await recheckInNewIsolate();
    expect(kv.put).toHaveBeenCalledTimes(2);
  });

  it("a page deleted from KV is written again, even by a delete that lands late", async () => {
    await render("one");
    // Revalidated in another location: it deletes the page from KV and has
    // this one drop its copies.
    await (await newIsolate()).dropCopies([KEY]);
    // Rendered again before the slowest delete got there.
    vi.advanceTimersByTime(1_000);
    await render("one");
    kv.store.clear();
    await recheckInNewIsolate();
    expect(await htmlInKv()).toBe("one");
    await recheckInNewIsolate();
    expect(kv.put).toHaveBeenCalledTimes(3);

    // Revalidated, as a recheck here finds, then current again.
    judge.revalidated = true;
    await recheckInNewIsolate();
    expect(kv.store.size).toBe(0);
    judge.revalidated = false;
    await recheckInNewIsolate();
    expect(await htmlInKv()).toBe("one");
  });

  it("a visitor waiting for a recheck does not wait for KV", async () => {
    entries[KEY] = { value: appPage("one"), lastModified: Date.now() };
    kv.put.mockReturnValue(new Promise<void>(() => {}));
    expect(
      isCurrentEntry(await (await newIsolate()).entryForLocation(KEY, false)),
    ).toBe(true);
  });
});

describe("how long KV keeps a page", () => {
  const KEY = "/acme/demo";
  const HOUR = 60 * 60 * 1000;
  const appPage = (revalidate: number | false) =>
    ({
      type: "app",
      html: "<p>one</p>",
      revalidate,
      meta: { status: 200 },
    }) as never;

  let kv: ReturnType<typeof createFakeKv>;

  beforeEach(() => {
    kv = createFakeKv();
    request.env.PAGE_CACHE_KV = kv;
  });

  it.each([
    [21_600, 172_800],
    [86_400, 172_800],
    [86_401, 604_800],
    [false, 604_800],
  ] as const)("revalidate %s: %i seconds", async (revalidate, seconds) => {
    await withColoCache(fakeStore({})).set(KEY, appPage(revalidate));
    await settle();
    expect(kv.put).toHaveBeenCalledTimes(1);
    expect(kv.put.mock.calls[0]![2]?.expirationTtl).toBe(seconds);
  });

  it("a page in use is written again after a day, not before", async () => {
    const cache = withColoCache(fakeStore({}));
    await cache.set(KEY, appPage(21_600));
    await settle();
    vi.advanceTimersByTime(23 * HOUR);
    await cache.get(KEY);
    await settle();
    expect(kv.put).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOUR);
    await cache.get(KEY);
    await settle();
    expect(kv.put).toHaveBeenCalledTimes(2);
  });

  it("a page nobody asked for in two days comes from the server and is written again", async () => {
    const cache = withColoCache(fakeStore({}));
    await cache.set(KEY, appPage(21_600));
    await settle();
    vi.advanceTimersByTime(48 * HOUR);
    held.clear();
    for (const [key, { expirationTtl }] of kv.store)
      if (expirationTtl! * 1000 <= 48 * HOUR) kv.store.delete(key);

    const url = new URL(`https://gitdiagram.com${KEY}`);
    expect(
      await fromCopy(
        new Request(url),
        url,
        { PAGE_CACHE_KV: kv },
        request.ctx,
        "no-build-id",
        async () => {},
      ),
    ).toBeNull();
    // The request goes on to the server, which still has the page.
    expect(isCurrentEntry(await cache.entryForLocation(KEY, false))).toBe(true);
    await settle();
    expect(kv.store.size).toBe(1);
  });
});

describe("Workers KV deletes: only for keys that can hold a page", () => {
  const PAGE_KEY = "/route-cache/APP_PAGE/repohash/$/acme/demo";
  const manifest: RouteCacheManifest = {
    staticRoutes: {},
    nonPrerenderedStatic: [],
    dynamicRoutes: [
      {
        regex: "^/([^/]+?)/([^/]+?)/diagram\\.png(?:/)?$",
        prefix: null,
        handler: "/route-cache/APP_ROUTE/hash/$",
      },
      {
        regex: "^/([^/]+?)/([^/]+?)/opengraph\\-image(?:/)?$",
        prefix: null,
        handler: "/route-cache/APP_ROUTE/hash/$",
      },
      {
        regex: "^/([^/]+?)/([^/]+?)(?:/)?$",
        prefix: "/route-cache/APP_PAGE/repohash/$",
      },
    ],
  };
  const tags = { "x-next-cache-tags": "_N_T_/acme/demo" };
  const okPage = {
    type: "app",
    html: "<p>v1</p>",
    revalidate: 300,
    meta: { status: 200, headers: tags },
  };
  const address = (key: string) =>
    `http://page-cache.local/incremental-cache/no-build-id/${encodeURIComponent(key)}.cache`;
  let kv: ReturnType<typeof createFakeKv>;
  let dropped: string[][];

  beforeEach(() => {
    kv = createFakeKv();
    dropped = [];
    request.env = {
      PAGE_CACHE_KV: kv,
      CRON_SECRET: "s3cret",
      PLACED_SERVER: {
        fetch: async (sent: Request) => {
          dropped.push(((await sent.json()) as { drop: string[] }).drop);
          return new Response(null, { status: 204 });
        },
      },
    };
  });

  const purge = async (path: string) => {
    await withColoPurge({
      name: "fake",
      writeTags: async () => undefined,
      hasBeenRevalidated: async () => false,
    } as unknown as NextModeTagCache).writeTags([`_N_T_${path}`]);
    await settle();
  };

  it.each([
    ["llms.txt", 200],
    ["llms.txt/acme-sponsor", 200],
    ["opengraph-image", 200],
    ["diagram.png", 404],
  ])(
    "deletes nothing for a route answer, however it is cached: %s (%i)",
    async (path, status) => {
      const key = `/route-cache/APP_ROUTE/hash/$/acme/demo/${path}`;
      const answer = {
        type: "route",
        body: "text",
        revalidate: 300,
        meta: { status, headers: tags },
      };
      const cache = withColoCache(fakeStore({}));
      await cache.set(key, answer as never);
      await settle();
      expect(held.has(address(key))).toBe(true);
      // Read back from R2 by a location without a copy, then rechecked.
      held.clear();
      await cache.get(key);
      await settle();
      expect(held.has(address(key))).toBe(true);
      vi.advanceTimersByTime(31_000);
      await cache.get(key);
      await settle();
      // Revalidated: the copy here goes, and there is none in KV.
      judge.revalidated = true;
      vi.advanceTimersByTime(11_000);
      expect(await cache.entryForLocation(key, true)).toEqual({
        absent: "invalidated",
      });
      expect(held.has(address(key))).toBe(false);
      expect(kv.delete).not.toHaveBeenCalled();
    },
  );

  const turnedInto: [string, Record<string, unknown>][] = [
    ["a not-found", { type: "notFound", revalidate: 300 }],
    ["a redirect", { type: "redirect", props: {}, revalidate: 300 }],
    ["a 404", { ...okPage, meta: { status: 404, headers: tags } }],
  ];
  const personal: [string, Record<string, unknown>][] = [
    ["Set-Cookie", { "set-cookie": "session=abc" }],
    ["private", { "cache-control": "private" }],
    ["no-store", { "cache-control": "no-store" }],
  ].map(([name, headers]) => [
    name as string,
    {
      ...okPage,
      meta: { status: 200, headers: { ...tags, ...(headers as object) } },
    },
  ]);

  it.each([...turnedInto, ...personal])(
    "deletes a page's KV copy when it renders as %s",
    async (_name, next) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const cache = withColoCache(fakeStore({}));
      await cache.set(PAGE_KEY, okPage as never);
      await settle();
      expect(kv.store.size).toBe(1);
      await cache.set(PAGE_KEY, next as never);
      await settle();
      expect(kv.store.size).toBe(0);
    },
  );

  it.each(turnedInto)(
    "deletes a page's KV copy when R2 is found to hold %s",
    async (_name, next) => {
      const entries: Record<string, { value: unknown; lastModified: number }> =
        {};
      const cache = withColoCache(fakeStore(entries));
      const seed = async () => {
        await cache.set(PAGE_KEY, okPage as never);
        await settle();
        expect(kv.store.size).toBe(1);
        entries[PAGE_KEY] = { value: next, lastModified: Date.now() };
      };
      // A location without a copy reads it.
      await seed();
      held.clear();
      await cache.get(PAGE_KEY);
      await settle();
      expect(kv.store.size).toBe(0);
      // A location with the old copy rechecks it.
      await seed();
      vi.advanceTimersByTime(31_000);
      await cache.get(PAGE_KEY);
      await settle();
      expect(kv.store.size).toBe(0);
    },
  );

  it.each(["/acme/demo/opengraph-image", "/acme/demo/diagram.png"])(
    "a purge of %s leaves KV alone and still drops the copies",
    async (path) => {
      setRouteCache(manifest);
      const key = `/route-cache/APP_ROUTE/hash/$${path}`;
      held.set(address(key), new Uint8Array());
      await purge(path);
      expect(kv.delete).not.toHaveBeenCalled();
      expect(held.has(address(key))).toBe(false);
      expect(dropped).toEqual([[key, path]]);
    },
  );

  it("a purge of a repository page deletes its one KV key and drops every copy", async () => {
    setRouteCache(manifest);
    await withColoCache(fakeStore({})).set(PAGE_KEY, okPage as never);
    await settle();
    expect(kv.store.size).toBe(1);
    await purge("/acme/demo");
    expect(kv.store.size).toBe(0);
    expect(kv.delete.mock.calls).toEqual([[await kvPageKey(PAGE_KEY)]]);
    expect(held.has(address(PAGE_KEY))).toBe(false);
    expect(dropped).toEqual([[PAGE_KEY, "/acme/demo"]]);
  });

  it("without a manifest the plain path is the page's key and is deleted", async () => {
    await withColoCache(fakeStore({})).set("/acme/demo", okPage as never);
    await settle();
    expect(kv.store.size).toBe(1);
    await purge("/acme/demo");
    expect(kv.store.size).toBe(0);
  });
});
