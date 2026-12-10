// @vitest-environment node
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextRscCacheBuster } from "./cloudflare-edge";
import { isManualEncodedResponse, type KvNamespace } from "./colo-cache";

/** The address Next's router asks for: the path with the `_rsc` it expects. */
async function rscUrl(path: string, headers: Record<string, string>) {
  const url = new URL(path, "https://gitdiagram.com");
  url.searchParams.set(
    "_rsc",
    (await nextRscCacheBuster(new Headers(headers))).hash,
  );
  return url;
}

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function browserRequest(url: URL, extra: Record<string, string> = {}) {
  return new Request(url, { headers: { "user-agent": BROWSER_UA, ...extra } });
}

interface StoredEntry {
  body: Uint8Array;
  headers: Headers;
  storedAt: number;
  maxAgeMs: number;
}

function createFakeCaches() {
  const store = new Map<string, StoredEntry>();
  const cache = {
    async put(key: string, response: Response) {
      const cc = response.headers.get("cache-control") ?? "";
      const match = /max-age=(\d+)/i.exec(cc);
      const maxAgeMs = match ? Number(match[1]) * 1000 : 0;
      const body = new Uint8Array(await response.arrayBuffer());
      store.set(key, {
        body,
        headers: new Headers(response.headers),
        storedAt: Date.now(),
        maxAgeMs,
      });
    },
    async match(key: string) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (Date.now() - entry.storedAt > entry.maxAgeMs) {
        store.delete(key);
        return undefined;
      }
      return new Response(new Uint8Array(entry.body), {
        status: 200,
        headers: new Headers(entry.headers),
      });
    },
  };
  return {
    store,
    caches: {
      open: vi.fn(async () => cache),
    },
  };
}

function createFakeKv() {
  const store = new Map<
    string,
    { value: Uint8Array; metadata: unknown; expirationTtl?: number }
  >();
  const getWithMetadata = vi.fn(async (key: string) => {
    const entry = store.get(key);
    if (!entry) return { value: null, metadata: null };
    return {
      value: new Uint8Array(entry.value).buffer,
      metadata: entry.metadata,
    };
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

function browseRscResponse(tag: string, valid = true) {
  const payload = valid
    ? `0:["$","$L1",null,{"initialResult":{"items":[{"username":"acme","repo":"${tag}"}],"total":1}}]`
    : `0:["$","$L1",null,{"initialResult":undefined}]`;
  return new Response(payload, {
    status: 200,
    headers: {
      "content-type": "text/x-component",
      vary: "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url",
    },
  });
}

function browseHtmlResponse(tag: string) {
  return new Response(
    `<!doctype html><html><body><div data-browse-tray="1">${tag}</div></body></html>`,
    {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    },
  );
}

describe("cloudflare/edge-answers /browse HTML caching", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not cache or serve cached HTML when request has extra query params", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:30:00.000Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers, matchEdgeAnswer } =
      await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const options = { buildId: "build-1" };

    // Populate canonical /browse
    const canonicalUrl = new URL("https://gitdiagram.com/browse");
    const first = await withEdgeAnswers(
      browserRequest(canonicalUrl),
      canonicalUrl,
      ctx,
      options,
      async () => browseHtmlResponse("canonical"),
    );
    expect(await first.text()).toContain("canonical");
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(1);

    // Extra tracking param must neither match the cached canonical entry nor store its own.
    const utmUrl = new URL("https://gitdiagram.com/browse?utm_source=visitor1");
    expect(
      await matchEdgeAnswer(
        browserRequest(utmUrl),
        utmUrl,
        ctx,
        options,
        async () => browseHtmlResponse("never"),
      ),
    ).toBeNull();
    const utmResponse = await withEdgeAnswers(
      browserRequest(utmUrl),
      utmUrl,
      ctx,
      options,
      async () => browseHtmlResponse("utm-fresh"),
    );
    expect(utmResponse.headers.get("x-edge-cache")).toBeNull();
    expect(await utmResponse.text()).toContain("utm-fresh");
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(1);
  });

  it("bounds /browse HTML cache lifetime (fresh + stale) to at most 5 minutes", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:10:00.000Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers, matchEdgeAnswer } =
      await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const options = { buildId: "build-1" };
    const url = new URL("https://gitdiagram.com/browse");

    const miss = await withEdgeAnswers(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("fresh-copy"),
    );
    expect(await miss.text()).toContain("fresh-copy");
    await Promise.all(pending.splice(0));

    const stored = [...fake.store.values()][0]!;
    expect(stored.headers.get("cache-control")).toBe("max-age=300");

    // At 120s: fresh HIT.
    vi.setSystemTime(new Date("2026-12-01T14:12:00.000Z"));
    const hit = await matchEdgeAnswer(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("refreshed"),
    );
    expect(hit?.headers.get("x-edge-cache")).toBe("HIT");

    // At 240s: STALE (within 5 min total), triggers refresh.
    vi.setSystemTime(new Date("2026-12-01T14:14:00.000Z"));
    const stale = await matchEdgeAnswer(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("refreshed"),
    );
    expect(stale?.headers.get("x-edge-cache")).toBe("STALE");
    await Promise.all(pending.splice(0));

    // At 301s (> 5 min): expired, must NOT serve stale HTML.
    vi.setSystemTime(new Date("2026-12-01T14:15:01.000Z"));
    const expired = await matchEdgeAnswer(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("never"),
    );
    expect(expired).toBeNull();
  });

  it("never serves cached /browse HTML across a sponsor rotation boundary and caps max-age to slot end", async () => {
    // 45 seconds before the 15:00 UTC hourly rotation boundary.
    vi.setSystemTime(new Date("2026-12-01T14:59:15.000Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers, matchEdgeAnswer } =
      await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const options = { buildId: "build-1" };
    const url = new URL("https://gitdiagram.com/browse");

    const miss = await withEdgeAnswers(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("hour-14-sponsor"),
    );
    expect(await miss.text()).toContain("hour-14-sponsor");
    await Promise.all(pending.splice(0));

    expect(fake.store.size).toBe(1);
    const stored = [...fake.store.values()][0]!;
    expect(stored.headers.get("cache-control")).toBe("max-age=45");

    // 10s later (14:59:25): still inside hour 14, serves cached HIT.
    vi.setSystemTime(new Date("2026-12-01T14:59:25.000Z"));
    const hit = await matchEdgeAnswer(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("unexpected"),
    );
    expect(hit).not.toBeNull();
    expect(hit?.headers.get("x-edge-cache")).toBe("HIT");
    expect(await hit?.text()).toContain("hour-14-sponsor");

    // At 15:00:00.000Z: new sponsor rotation slot -> must MISS, never serve hour 14 HTML.
    vi.setSystemTime(new Date("2026-12-01T15:00:00.000Z"));
    const afterBoundary = await matchEdgeAnswer(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("unexpected"),
    );
    expect(afterBoundary).toBeNull();
  });

  it("skips caching /browse HTML when rendering straddles a sponsor rotation boundary", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:59:59.500Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers } = await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const url = new URL("https://gitdiagram.com/browse");

    const response = await withEdgeAnswers(
      browserRequest(url),
      url,
      ctx,
      { buildId: "build-1" },
      async () => {
        vi.setSystemTime(new Date("2026-12-01T15:00:00.200Z"));
        return browseHtmlResponse("straddled");
      },
    );
    expect(await response.text()).toContain("straddled");
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(0);
  });

  it("invalidates cached /browse HTML when buildId changes on deploy", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:30:00.000Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers, matchEdgeAnswer } =
      await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const url = new URL("https://gitdiagram.com/browse");

    const v1 = await withEdgeAnswers(
      browserRequest(url),
      url,
      ctx,
      { buildId: "deploy-v1" },
      async () => browseHtmlResponse("v1-html"),
    );
    expect(await v1.text()).toContain("v1-html");
    await Promise.all(pending.splice(0));

    // Same URL on deploy-v2 must MISS rather than serving v1 hydration HTML.
    const v2Hit = await matchEdgeAnswer(
      browserRequest(url),
      url,
      ctx,
      { buildId: "deploy-v2" },
      async () => browseHtmlResponse("v2-html"),
    );
    expect(v2Hit).toBeNull();
  });

  it("does not serve browser-cached /browse HTML to a link-preview bot", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:30:00.000Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers, matchEdgeAnswer } =
      await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const options = { buildId: "build-1" };
    const url = new URL("https://gitdiagram.com/browse");

    // Browser visit warms the cache with streamed HTML.
    const browserRes = await withEdgeAnswers(
      browserRequest(url),
      url,
      ctx,
      options,
      async () => browseHtmlResponse("browser-streamed"),
    );
    expect(await browserRes.text()).toContain("browser-streamed");
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(1);

    // Link-preview bot must bypass the browser cache and get blocking-head HTML directly.
    const botReq = new Request(url, {
      headers: { "user-agent": "Twitterbot/1.0" },
    });
    expect(
      await matchEdgeAnswer(botReq, url, ctx, options, async () =>
        browseHtmlResponse("never"),
      ),
    ).toBeNull();
    const botRes = await withEdgeAnswers(botReq, url, ctx, options, async () =>
      browseHtmlResponse("bot-blocking-head"),
    );
    expect(botRes.headers.get("x-edge-cache")).toBeNull();
    expect(await botRes.text()).toContain("bot-blocking-head");
  });

  it("subtracts upstream tier age and skips storing upstream STALE API responses", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:10:00.000Z"));
    const fake = createFakeCaches();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers } = await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const options = { buildId: "build-1" };

    // Upstream STALE response should be served but not cached locally.
    const staleUrl = new URL("https://gitdiagram.com/api/video/catalog?p=1");
    await withEdgeAnswers(
      browserRequest(staleUrl),
      staleUrl,
      ctx,
      options,
      async () =>
        new Response('{"stale":true}', {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cdn-cache-control":
              "public, max-age=60, stale-while-revalidate=600",
            "x-edge-cache": "STALE",
            age: "120",
          },
        }),
    );
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(0);

    // Upstream HIT with age=40 leaves only 20s fresh at edge tier.
    const agedUrl = new URL("https://gitdiagram.com/api/video/catalog?p=2");
    await withEdgeAnswers(
      browserRequest(agedUrl),
      agedUrl,
      ctx,
      options,
      async () =>
        new Response('{"aged":true}', {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cdn-cache-control":
              "public, max-age=60, stale-while-revalidate=600",
            "x-edge-cache": "HIT",
            age: "40",
          },
        }),
    );
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(1);
    const stored = [...fake.store.values()][0]!;
    expect(stored.headers.get("x-edge-fresh-for")).toBe("20");
    expect(stored.headers.get("cache-control")).toBe("max-age=620");
  });

  it("caches /browse RSC navigations in Cache API and global KV with pre-compressed gzip", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:30:00.000Z"));
    const fake = createFakeCaches();
    const kv = createFakeKv();
    vi.stubGlobal("caches", fake.caches);
    const { withEdgeAnswers, matchEdgeAnswer } =
      await import("../../cloudflare/edge-answers");

    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const tiers: string[] = [];
    const options = {
      buildId: "build-1",
      kv,
      onTier: (tier: string) => tiers.push(tier),
    };
    const fromHomeTree = encodeURIComponent(
      JSON.stringify([
        "",
        { children: ["__PAGE__", {}, null, null] },
        null,
        null,
      ]),
    );
    const fromRepoTree = encodeURIComponent(
      JSON.stringify([
        "",
        { children: [["username", "fastapi", "d"], {}, null, null] },
        null,
        null,
      ]),
    );

    // Miss on RSC click from home -> warms both local Cache API and global KV.
    const urlHome = await rscUrl("/browse", {
      rsc: "1",
      "next-router-state-tree": fromHomeTree,
    });
    const miss = await withEdgeAnswers(
      browserRequest(urlHome, {
        rsc: "1",
        "next-router-state-tree": fromHomeTree,
      }),
      urlHome,
      ctx,
      options,
      async () => browseRscResponse("demo-repo"),
    );
    expect(miss.headers.get("x-edge-cache")).toBe("MISS");
    expect(await miss.text()).toContain("demo-repo");
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(1);
    expect(kv.store.size).toBe(1);

    // Clicking Browse from a DIFFERENT page (/fastapi/fastapi, different `_rsc`)
    // in a COLD colo (empty Cache API) hits KV and returns pre-compressed gzip!
    fake.store.clear();
    const urlRepo = await rscUrl("/browse", {
      rsc: "1",
      "next-router-state-tree": fromRepoTree,
    });
    const kvHit = await matchEdgeAnswer(
      browserRequest(urlRepo, {
        rsc: "1",
        "next-router-state-tree": fromRepoTree,
        "accept-encoding": "gzip, br",
      }),
      urlRepo,
      ctx,
      options,
      async () => browseRscResponse("never"),
    );
    expect(kvHit).not.toBeNull();
    expect(kvHit!.headers.get("x-edge-cache")).toBe("HIT");
    expect(kvHit!.headers.get("content-type")).toBe("text/x-component");
    expect(kvHit!.headers.get("content-encoding")).toBe("gzip");
    expect(isManualEncodedResponse(kvHit!)).toBe(true);
    expect(
      gunzipSync(Buffer.from(await kvHit!.arrayBuffer())).toString("utf8"),
    ).toContain("demo-repo");
    expect(tiers).toEqual(["kv"]);

    // KV hit promoted back into local Cache API.
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(1);

    // Invalid RSC payload (missing initialResult.items) is never cached.
    fake.store.clear();
    kv.store.clear();
    const failedUrl = await rscUrl("/browse?sort=stars_desc", {
      rsc: "1",
      "next-router-state-tree": fromHomeTree,
    });
    await withEdgeAnswers(
      browserRequest(failedUrl, {
        rsc: "1",
        "next-router-state-tree": fromHomeTree,
      }),
      failedUrl,
      ctx,
      options,
      async () => browseRscResponse("empty", false),
    );
    await Promise.all(pending.splice(0));
    expect(fake.store.size).toBe(0);
    expect(kv.store.size).toBe(0);
  });

  it("logs and falls through cleanly when /browse KV read fails", async () => {
    vi.setSystemTime(new Date("2026-12-01T14:30:00.000Z"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createFakeCaches();
    const kv = createFakeKv();
    kv.getWithMetadata.mockRejectedValueOnce(new Error("kv down"));
    vi.stubGlobal("caches", fake.caches);
    const { matchEdgeAnswer } = await import("../../cloudflare/edge-answers");

    const url = new URL("https://gitdiagram.com/browse");
    const hit = await matchEdgeAnswer(
      browserRequest(url),
      url,
      { waitUntil: () => undefined },
      { buildId: "build-1", kv },
      async () => browseHtmlResponse("never"),
    );
    expect(hit).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('"event":"edge.browse_kv_read_failed"'),
    );
  });
});
