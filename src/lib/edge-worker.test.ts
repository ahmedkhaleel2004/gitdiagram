// @vitest-environment node
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEdgeHandler } from "../../cloudflare/edge-handler";
import { agentFamily } from "./agent-families";
import { WARM_SECRET_HEADER, nextRscCacheBuster } from "./cloudflare-edge";
import {
  ENTRY_WANTED,
  UNROUTED,
  kvPageKey,
  type KvNamespace,
} from "./colo-cache";
import { isNoindexRepositoryPath } from "./noindex-repos";
import { staticFileKey, staticFileType } from "./static-files";

const TEST_BUILD = {
  buildId: "edge-test-build",
  routeCache: {
    staticRoutes: {
      "/": {
        key: "/route-cache/APP_PAGE/homehash/$/index",
        revalidate: 300,
      },
    },
    nonPrerenderedStatic: ["/browse"],
    dynamicRoutes: [
      {
        regex: "^/([^/]+?)/([^/]+?)(?:/)?$",
        prefix: "/route-cache/APP_PAGE/repohash/$",
      },
    ],
  },
};

const TEST_SITE_HEADERS = {
  "Content-Security-Policy": "default-src 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function loadEdgeWorker() {
  return createEdgeHandler(TEST_BUILD, TEST_SITE_HEADERS);
}

function createFakeCaches() {
  const buckets = new Map<
    string,
    Map<string, { body: Uint8Array; headers: [string, string][] }>
  >();
  return {
    buckets,
    caches: {
      open: vi.fn(async (name: string) => {
        let store = buckets.get(name);
        if (!store) buckets.set(name, (store = new Map()));
        return {
          async match(key: string) {
            const hit = store.get(key);
            return hit
              ? new Response(new Uint8Array(hit.body), {
                  status: 200,
                  headers: hit.headers,
                })
              : undefined;
          },
          async put(key: string, response: Response) {
            store.set(key, {
              body: new Uint8Array(await response.arrayBuffer()),
              headers: [...response.headers],
            });
          },
          async delete(key: string) {
            return store.delete(key);
          },
        };
      }),
    },
  };
}

function createFakeKv() {
  const store = new Map<string, { value: Uint8Array; metadata: unknown }>();
  const getWithMetadata = vi.fn(async (key: string) => {
    const hit = store.get(key);
    if (!hit) return { value: null, metadata: null };
    return {
      value: new Uint8Array(hit.value).buffer,
      metadata: hit.metadata,
    };
  });
  const put = vi.fn(
    async (
      key: string,
      value: ArrayBuffer | ArrayBufferView | string,
      options?: { metadata?: unknown },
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
      store.set(key, { value: bytes, metadata: options?.metadata ?? null });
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

describe("cloudflare/edge Worker end-to-end", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T14:30:00.000Z"));
    vi.spyOn(crypto.subtle, "digest").mockImplementation(
      async (_alg, data) =>
        new Uint8Array(
          createHash("md5")
            .update(new Uint8Array(data as ArrayBuffer))
            .digest(),
        ).buffer,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("answers a cold-colo public page from KV pre-compressed without waking SITE or SERVER, and applies noindex rules", async () => {
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const kv = createFakeKv();
    const optedOutPath = "/romhackman/minimsys";
    expect(isNoindexRepositoryPath(optedOutPath)).toBe(true);
    const routeKey = `/route-cache/APP_PAGE/repohash/$${optedOutPath}`;
    const html = "<!doctype html><html><body>kv-page</body></html>";
    const k = await kvPageKey(routeKey, {
      prefix: "incremental-cache",
      build: TEST_BUILD.buildId,
    });
    await kv.put(k, gzipSync(html), {
      metadata: {
        v: 2,
        enc: "gzip",
        lm: Date.now() - 10_000,
        wa: Date.now() - 5_000,
        rv: "21600",
        et: '"abc123"',
      },
    });

    const siteFetch = vi.fn(async () => new Response("site"));
    const serverFetch = vi.fn(async () => new Response("server"));
    const env = {
      SITE: { fetch: siteFetch },
      SERVER: { fetch: serverFetch },
      PAGE_CACHE_KV: kv,
      LIMIT_REPO_PAGE: { limit: vi.fn(async () => ({ success: true })) },
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const edge = loadEdgeWorker();

    const response = await edge.fetch(
      new Request(`https://gitdiagram.com${optedOutPath}`, {
        headers: {
          "user-agent": BROWSER_UA,
          "accept-encoding": "gzip, deflate, br",
        },
      }),
      env,
      ctx,
    );

    expect(response.status).toBe(200);
    expect(siteFetch).not.toHaveBeenCalled();
    expect(serverFetch).not.toHaveBeenCalled();
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("server-timing")).toContain("kv;dur=");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("content-security-policy")).toBe(
      TEST_SITE_HEADERS["Content-Security-Policy"],
    );
    expect(
      gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8"),
    ).toBe(html);
    await Promise.all(pending.splice(0));
  });

  it("handles /browse RSC directly via warm placed SERVER + KV without waking SITE", async () => {
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const kv = createFakeKv();
    const siteFetch = vi.fn(async () => new Response("site-should-not-wake"));
    const rscPayload =
      '0:["$","$L1",null,{"initialResult":{"items":[{"username":"fastapi","repo":"fastapi"}],"total":1}}]';
    const serverFetch = vi.fn(
      async () =>
        new Response(rscPayload, {
          status: 200,
          headers: { "content-type": "text/x-component" },
        }),
    );
    const env = {
      SITE: { fetch: siteFetch },
      SERVER: { fetch: serverFetch },
      PAGE_CACHE_KV: kv,
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const edge = loadEdgeWorker();

    const fromHomeTree = encodeURIComponent(
      JSON.stringify([
        "",
        { children: ["__PAGE__", {}, null, null] },
        null,
        null,
      ]),
    );

    const rsc = (
      await nextRscCacheBuster(
        new Headers({ rsc: "1", "next-router-state-tree": fromHomeTree }),
      )
    ).hash;
    // 1. First click -> misses Cache API & KV -> goes straight to warm placed SERVER.
    const miss = await edge.fetch(
      new Request(`https://gitdiagram.com/browse?_rsc=${rsc}`, {
        headers: {
          "user-agent": BROWSER_UA,
          rsc: "1",
          "next-router-state-tree": fromHomeTree,
        },
      }),
      env,
      ctx,
    );
    expect(miss.status).toBe(200);
    expect(miss.headers.get("x-edge-cache")).toBe("MISS");
    expect(siteFetch).not.toHaveBeenCalled();
    expect(serverFetch).toHaveBeenCalledTimes(1);
    expect(await miss.text()).toContain("fastapi");
    await Promise.all(pending.splice(0));

    // 2. Second click from a cold colo (Cache API cleared) -> hits KV!
    for (const bucket of fakeCaches.buckets.values()) bucket.clear();
    const kvHit = await edge.fetch(
      new Request(`https://gitdiagram.com/browse?_rsc=${rsc}`, {
        headers: {
          "user-agent": BROWSER_UA,
          rsc: "1",
          "next-router-state-tree": fromHomeTree,
          "accept-encoding": "gzip",
        },
      }),
      env,
      ctx,
    );
    expect(kvHit.status).toBe(200);
    expect(kvHit.headers.get("x-edge-cache")).toBe("HIT");
    expect(kvHit.headers.get("server-timing")).toContain("kv;dur=");
    expect(siteFetch).not.toHaveBeenCalled();
    expect(serverFetch).toHaveBeenCalledTimes(1);
    expect(
      gunzipSync(Buffer.from(await kvHit.arrayBuffer())).toString("utf8"),
    ).toBe(rscPayload);
  });

  it("proxies /phx9a/* directly to PostHog without waking SITE and overwrites security headers", async () => {
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const upstreamFetch = vi.fn(
      async () =>
        new Response('{"status":1}', {
          status: 200,
          headers: {
            "content-type": "application/json",
            "content-security-policy": "default-src *",
          },
        }),
    );
    vi.stubGlobal("fetch", upstreamFetch);

    const siteFetch = vi.fn(async () => new Response("site-should-not-wake"));
    const env = { SITE: { fetch: siteFetch } };
    const ctx = { waitUntil: () => undefined };
    const edge = loadEdgeWorker();

    const postRes = await edge.fetch(
      new Request("https://gitdiagram.com/phx9a/e/?v=3", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.22",
          cookie: "gitdiagram_github_pat=secret; ph_test=1",
        },
        body: JSON.stringify({ event: "$pageview" }),
      }),
      env,
      ctx,
    );

    expect(postRes.status).toBe(200);
    expect(siteFetch).not.toHaveBeenCalled();
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = upstreamFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(targetUrl).toBe("https://us.i.posthog.com/e/?v=3");
    expect(init.method).toBe("POST");
    const sentHeaders = init.headers as Headers;
    expect(sentHeaders.get("x-forwarded-for")).toBe("198.51.100.22");
    expect(sentHeaders.get("cookie")).toBeNull();
    expect(postRes.headers.get("content-security-policy")).toBe(
      TEST_SITE_HEADERS["Content-Security-Policy"],
    );
    expect(postRes.headers.get("server-timing")).toContain("posthog;dur=");

    // Static PostHog asset routes to us-assets.i.posthog.com
    await edge.fetch(
      new Request("https://gitdiagram.com/phx9a/static/array.js"),
      env,
      ctx,
    );
    expect((upstreamFetch.mock.calls[1] as unknown as [string])[0]).toBe(
      "https://us-assets.i.posthog.com/static/array.js",
    );
  });

  it("preserves markdown twin bypass, gitdiagram_* credential pass-through, and warm rate-limit bypass", async () => {
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const kv = createFakeKv();
    const routeKey = "/route-cache/APP_PAGE/repohash/$/fastapi/fastapi";
    const k = await kvPageKey(routeKey, {
      prefix: "incremental-cache",
      build: TEST_BUILD.buildId,
    });
    await kv.put(k, gzipSync("<!doctype html><html><body>html</body></html>"), {
      metadata: {
        v: 2,
        enc: "gzip",
        lm: Date.now() - 1000,
        wa: Date.now() - 1000,
        rv: "21600",
        et: '"e1"',
      },
    });

    const siteFetch = vi.fn(async () => new Response("from-site"));
    const limitMock = vi.fn(async () => ({ success: false }));
    const env = {
      SITE: { fetch: siteFetch },
      PAGE_CACHE_KV: kv,
      CRON_SECRET: "warm-secret-xyz",
      LIMIT_REPO_PAGE: { limit: limitMock },
    };
    const ctx = { waitUntil: () => undefined };
    const edge = loadEdgeWorker();

    // 1. Markdown twin (.md & Accept: text/markdown) always goes to SITE.
    const md1 = await edge.fetch(
      new Request("https://gitdiagram.com/fastapi/fastapi.md"),
      env,
      ctx,
    );
    expect(await md1.text()).toBe("from-site");
    const md2 = await edge.fetch(
      new Request("https://gitdiagram.com/fastapi/fastapi", {
        headers: { accept: "text/markdown" },
      }),
      env,
      ctx,
    );
    expect(await md2.text()).toBe("from-site");
    expect(siteFetch).toHaveBeenCalledTimes(2);

    // 2. Credential cookie passes POST /api/credentials through to SITE.
    const cred = await edge.fetch(
      new Request("https://gitdiagram.com/api/credentials", {
        method: "POST",
        headers: {
          origin: "https://gitdiagram.com",
          "content-type": "application/json",
          cookie: "gitdiagram_github_connection=sealed",
        },
        body: JSON.stringify({ action: "status" }),
      }),
      env,
      ctx,
    );
    expect(await cred.text()).toBe("from-site");
    expect(siteFetch).toHaveBeenCalledTimes(3);

    // 3. Rate limit blocks ordinary caller, but authorized warm secret bypasses LIMIT_REPO_PAGE.
    const limited = await edge.fetch(
      new Request("https://gitdiagram.com/fastapi/fastapi", {
        headers: { "user-agent": BROWSER_UA },
      }),
      env,
      ctx,
    );
    expect(limited.status).toBe(429);

    const warmed = await edge.fetch(
      new Request("https://gitdiagram.com/fastapi/fastapi", {
        headers: {
          "user-agent": BROWSER_UA,
          [WARM_SECRET_HEADER]: "warm-secret-xyz",
        },
      }),
      env,
      ctx,
    );
    expect(warmed.status).toBe(200);
    expect(await warmed.text()).toContain("html");
  });

  it("answers a newer build's file from KV, and never lets a missing one be kept", async () => {
    vi.stubGlobal("caches", createFakeCaches().caches);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const kv = createFakeKv();
    const path = "/_next/static/chunks/new-build.js";
    await kv.put(staticFileKey(path), "console.log(1)", {
      metadata: { type: staticFileType(path) },
    });
    // The site's Worker: one file of its own, and a careless "not found".
    const site = vi.fn(async (request: Request) =>
      request.url.endsWith("/site-has-it.js")
        ? new Response("site", { headers: { "Cache-Control": "immutable" } })
        : new Response("no", {
            status: 404,
            headers: { "Cache-Control": "public, max-age=60" },
          }),
    );
    const env = {
      SITE: { fetch: site },
      PAGE_CACHE_KV: kv,
    };
    const ask = (pathname: string, method = "GET") =>
      loadEdgeWorker().fetch(
        new Request(`https://gitdiagram.com${pathname}`, {
          method,
          headers: { "user-agent": BROWSER_UA },
        }),
        env,
        { waitUntil: () => undefined },
      );

    const found = await ask(path);
    expect(found.status).toBe(200);
    expect(await found.text()).toBe("console.log(1)");
    expect(found.headers.get("content-type")).toBe("text/javascript");
    expect(found.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(found.headers.get("access-control-allow-origin")).toBe("*");
    expect(found.headers.get("x-content-type-options")).toBe("nosniff");
    const head = await ask(path, "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect(site).not.toHaveBeenCalled();

    const own = await ask("/_next/static/chunks/site-has-it.js");
    expect(await own.text()).toBe("site");
    expect(own.headers.get("cache-control")).toBe("immutable");

    const missing = await ask("/_next/static/chunks/gone.js");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");

    // Workers KV down: said so, and the site's Worker still answers.
    kv.getWithMetadata.mockRejectedValueOnce(new Error("kv down"));
    const spare = await ask("/_next/static/chunks/site-has-it.js");
    expect(await spare.text()).toBe("site");
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      {
        event: "edge.static_file_missing",
        path: "/_next/static/chunks/gone.js",
        status: 404,
      },
      {
        event: "edge.static_file_missing",
        path: "/_next/static/chunks/site-has-it.js",
        status: 200,
        error: "kv down",
      },
    ]);
  });

  it("refuses a caller over the repository-page limit before any cache read, and counts each request once", async () => {
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const kv = createFakeKv();
    let allowed = false;
    const limit = vi.fn(async () => ({ success: allowed }));
    const siteFetch = vi.fn(async (_request: Request) => new Response("site"));
    // The placed server cannot answer: the site's Worker does.
    const serverFetch = vi.fn(async () => new Response(null, { status: 503 }));
    const env = {
      SITE: { fetch: siteFetch },
      SERVER: { fetch: serverFetch },
      PAGE_CACHE_KV: kv,
      CRON_SECRET: "warm-secret-xyz",
      LIMIT_REPO_PAGE: { limit },
    };
    const ctx = { waitUntil: () => undefined };
    const edge = loadEdgeWorker();
    const visit = () =>
      edge.fetch(
        new Request("https://gitdiagram.com/limited-owner/limited-repo", {
          headers: { "user-agent": BROWSER_UA },
        }),
        env,
        ctx,
      );

    const limited = await visit();
    expect(limited.status).toBe(429);
    expect(limit).toHaveBeenCalledTimes(1);
    // Nothing read from KV, no server asked.
    expect(kv.getWithMetadata).not.toHaveBeenCalled();
    expect(serverFetch).not.toHaveBeenCalled();

    // Allowed, and passed on to the site's Worker: it is told the request
    // was counted (the warm-up secret), so it is not counted twice.
    allowed = true;
    expect(await (await visit()).text()).toBe("site");
    expect(limit).toHaveBeenCalledTimes(2);
    const onward = siteFetch.mock.calls[0]![0];
    expect(onward.headers.get(WARM_SECRET_HEADER)).toBe("warm-secret-xyz");
  });

  it("answers scanners with its own 404 and a caller over the limit with 429, on the site's headers", async () => {
    vi.stubGlobal("caches", createFakeCaches().caches);
    const siteFetch = vi.fn(async () => new Response("site"));
    const env = {
      SITE: { fetch: siteFetch },
      PAGE_CACHE_KV: createFakeKv(),
      LIMIT_REPO_PAGE: { limit: vi.fn(async () => ({ success: false })) },
    };
    const ctx = { waitUntil: () => undefined };
    const visit = (path: string) =>
      loadEdgeWorker().fetch(
        new Request(`https://gitdiagram.com${path}`, {
          headers: { "user-agent": BROWSER_UA },
        }),
        env,
        ctx,
      );

    const scanned = await visit("/wp-login.php");
    expect(scanned.status).toBe(404);
    expect(await scanned.text()).toBe("Not Found");
    const limited = await visit("/some-owner/some-repo");
    expect(limited.status).toBe(429);
    expect(await limited.text()).toBe("Too Many Requests");
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(limited.headers.get("x-robots-tag")).toBeNull();
    expect(scanned.headers.get("x-robots-tag")).toBe("noindex");
    for (const { headers } of [scanned, limited]) {
      expect(headers.get("cache-control")).toBe("no-store");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(siteFetch).not.toHaveBeenCalled();

    // The www domain is the site's Worker's to redirect, whatever the path.
    const www = await loadEdgeWorker().fetch(
      new Request("https://www.gitdiagram.com/wp-login.php"),
      env,
      ctx,
    );
    expect(await www.text()).toBe("site");
  });

  it("answers a held page with 304 when nothing changed, and keeps other hosts out of search", async () => {
    vi.stubGlobal("caches", createFakeCaches().caches);
    const counts = vi.fn(
      async (_url: string, _init: RequestInit) => new Response("[]"),
    );
    vi.stubGlobal("fetch", counts);
    const kv = createFakeKv();
    const key = await kvPageKey("/route-cache/APP_PAGE/repohash/$/held/page", {
      prefix: "incremental-cache",
      build: TEST_BUILD.buildId,
    });
    await kv.put(key, gzipSync("<!doctype html><html></html>"), {
      metadata: {
        v: 2,
        enc: "gzip",
        lm: Date.now() - 1000,
        wa: Date.now() - 1000,
        rv: "21600",
        et: '"held"',
        hd: { "vercel-cdn-cache-control": "max-age=60" },
      },
    });
    const pending: Promise<unknown>[] = [];
    const visit = (host: string, headers: Record<string, string>) =>
      loadEdgeWorker().fetch(
        new Request(`https://${host}/held/page`, { headers }),
        {
          SITE: { fetch: vi.fn(async () => new Response("site")) },
          PAGE_CACHE_KV: kv,
          UPSTASH_REDIS_REST_URL: "https://state.example/",
          UPSTASH_REDIS_REST_TOKEN: "token",
        },
        { waitUntil: (work: Promise<unknown>) => void pending.push(work) },
      );

    const same = await visit("gitdiagram.com", {
      "user-agent": "Mozilla/5.0; compatible; GPTBot/1.2",
      "accept-encoding": "gzip",
      "if-none-match": 'W/"held"',
    });
    expect(same.status).toBe(304);
    expect(same.body).toBeNull();
    expect(same.headers.get("content-encoding")).toBeNull();
    // What spoke to the platform's own cache stays here.
    expect(same.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(same.headers.get("vercel-cdn-cache-control")).toBeNull();
    expect(same.headers.get("x-robots-tag")).toBeNull();
    // The crawler is counted, by one request that names itself.
    expect(counts).toHaveBeenCalledTimes(1);
    const [address, sent] = counts.mock.calls[0]!;
    expect(address).toBe("https://state.example/pipeline");
    expect(sent.headers).toMatchObject({
      Authorization: "Bearer token",
      "User-Agent": "node",
    });

    const elsewhere = await visit("copy.example", {
      "user-agent": BROWSER_UA,
      "accept-encoding": "gzip",
    });
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.headers.get("x-robots-tag")).toBe("noindex");
    await Promise.all(pending);
  });

  it("asks the placed server itself for an API read and a page, marked and pinned to its build", async () => {
    vi.stubGlobal("caches", createFakeCaches().caches);
    const serverFetch = vi.fn(async (request: Request) =>
      Response.json({ asked: new URL(request.url).pathname }),
    );
    const edge = loadEdgeWorker();
    const env = {
      SITE: { fetch: vi.fn(async () => new Response("site")) },
      SERVER: { fetch: serverFetch },
      SERVER_VERSION_OVERRIDE: 'gitdiagram-server="v1"',
    };
    const pending: Promise<unknown>[] = [];
    const visit = async (path: string) => {
      const response = await edge.fetch(
        new Request(`https://gitdiagram.com${path}`, {
          headers: {
            "user-agent": BROWSER_UA,
            "cf-connecting-ip": "198.51.100.22",
            "x-gitdiagram-warm": "not the secret",
            // Only this Worker says which entry it wants, never a visitor.
            [ENTRY_WANTED]: "/a/visitor/s/own",
          },
        }),
        env,
        { waitUntil: (work: Promise<unknown>) => void pending.push(work) },
      );
      await response.text();
      return serverFetch.mock.lastCall![0].headers;
    };
    const api = await visit("/api/video/catalog");
    expect(api.get(ENTRY_WANTED)).toBeNull();
    const page = await visit("/not-held/here");
    expect(page.get(ENTRY_WANTED)).toBe(
      "/route-cache/APP_PAGE/repohash/$/not-held/here",
    );
    for (const headers of [api, page]) {
      expect(headers.get(UNROUTED)).toBe("1");
      expect(headers.get("cloudflare-workers-version-overrides")).toBe(
        'gitdiagram-server="v1"',
      );
      expect(headers.get("x-real-ip")).toBe("198.51.100.22");
      expect(headers.get(WARM_SECRET_HEADER)).toBeNull();
    }
    expect(serverFetch).toHaveBeenCalledTimes(2);
    expect(env.SITE.fetch).not.toHaveBeenCalled();
    await Promise.all(pending);
  });

  it("renders a stale page again without counting the crawler who asked for it twice", async () => {
    vi.stubGlobal("caches", createFakeCaches().caches);
    const counts = vi.fn(async () => new Response("[]"));
    vi.stubGlobal("fetch", counts);
    const kv = createFakeKv();
    const key = await kvPageKey("/route-cache/APP_PAGE/repohash/$/old/page", {
      prefix: "incremental-cache",
      build: TEST_BUILD.buildId,
    });
    const sevenHours = 7 * 3600_000;
    await kv.put(
      key,
      gzipSync("<!doctype html><html><body>old</body></html>"),
      {
        metadata: {
          v: 2,
          enc: "gzip",
          lm: Date.now() - sevenHours,
          wa: Date.now() - sevenHours,
          rv: "21600",
          et: '"old"',
        },
      },
    );
    const siteFetch = vi.fn(async (_request: Request) => new Response("site"));
    const limit = vi.fn(async () => ({ success: true }));
    const response = await loadEdgeWorker().fetch(
      new Request("https://gitdiagram.com/old/page", {
        headers: {
          "user-agent": "Mozilla/5.0; compatible; GPTBot/1.2",
          "accept-encoding": "gzip",
        },
      }),
      {
        SITE: { fetch: siteFetch },
        PAGE_CACHE_KV: kv,
        CRON_SECRET: "warm-secret-xyz",
        LIMIT_REPO_PAGE: { limit },
        UPSTASH_REDIS_REST_URL: "https://state.example",
        UPSTASH_REDIS_REST_TOKEN: "token",
      },
      { waitUntil: () => undefined },
    );
    expect(response.headers.get("x-opennext-cache")).toBe("STALE");
    expect(counts).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledTimes(1);

    // The site's Worker counts by the user agent, and lets the secret through.
    expect(siteFetch).toHaveBeenCalledTimes(1);
    const refresh = siteFetch.mock.calls[0]![0];
    expect(refresh.url).toBe("https://gitdiagram.com/old/page");
    expect(agentFamily(refresh.headers.get("user-agent"))).toBeNull();
    expect(refresh.headers.get(WARM_SECRET_HEADER)).toBe("warm-secret-xyz");
  });

  it("never answers a /browse RSC request whose `_rsc` Next would redirect from a kept copy", async () => {
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const kv = createFakeKv();
    const rscPayload = '0:{"initialResult":{"items":[{"repo":"fastapi"}]}}';
    const serverFetch = vi.fn(
      async () =>
        new Response(rscPayload, {
          status: 200,
          headers: { "content-type": "text/x-component" },
        }),
    );
    const env = {
      SITE: { fetch: vi.fn(async () => new Response("site")) },
      SERVER: { fetch: serverFetch },
      PAGE_CACHE_KV: kv,
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const edge = loadEdgeWorker();
    // No router headers: Next expects `_rsc=` (empty); anything else it
    // redirects, so it is never answered from, or kept in, a copy.
    for (const rsc of ["wrong", "abc12"]) {
      const response = await edge.fetch(
        new Request(`https://gitdiagram.com/browse?_rsc=${rsc}`, {
          headers: { "user-agent": BROWSER_UA, rsc: "1" },
        }),
        env,
        ctx,
      );
      await response.text();
      await Promise.all(pending.splice(0));
      expect(response.headers.get("x-edge-cache")).toBeNull();
    }
    expect(kv.put).not.toHaveBeenCalled();
    expect(serverFetch).toHaveBeenCalledTimes(2);
    // The `_rsc` Next accepts is kept as before.
    const kept = await edge.fetch(
      new Request("https://gitdiagram.com/browse?_rsc=", {
        headers: { "user-agent": BROWSER_UA, rsc: "1" },
      }),
      env,
      ctx,
    );
    await kept.text();
    await Promise.all(pending.splice(0));
    expect(kept.headers.get("x-edge-cache")).toBe("MISS");
    expect(kv.put).toHaveBeenCalledTimes(1);
  });

  it("logs and falls through to SERVER when KV throws on a public page", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakeCaches = createFakeCaches();
    vi.stubGlobal("caches", fakeCaches.caches);
    const kv = createFakeKv();
    kv.getWithMetadata.mockRejectedValueOnce(new Error("kv outage"));
    const siteFetch = vi.fn(async () => new Response("site"));
    const serverFetch = vi.fn(
      async () =>
        new Response("<!doctype html><html><body>from-server</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const env = {
      SITE: { fetch: siteFetch },
      SERVER: { fetch: serverFetch },
      PAGE_CACHE_KV: kv,
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    const edge = loadEdgeWorker();

    const response = await edge.fetch(
      new Request("https://gitdiagram.com/", {
        headers: { "user-agent": BROWSER_UA },
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("from-server");
    expect(serverFetch).toHaveBeenCalledTimes(1);
    expect(siteFetch).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('"event":"edge.kv_read_failed"'),
    );
  });
});
