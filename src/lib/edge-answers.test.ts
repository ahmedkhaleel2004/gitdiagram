// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface StoredEntry {
  body: string;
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
      const body = await response.text();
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
      return new Response(entry.body, {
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
      new Request(canonicalUrl),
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
        new Request(utmUrl),
        utmUrl,
        ctx,
        options,
        async () => browseHtmlResponse("never"),
      ),
    ).toBeNull();
    const utmResponse = await withEdgeAnswers(
      new Request(utmUrl),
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
      new Request(url),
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
      new Request(url),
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
      new Request(url),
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
      new Request(url),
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
      new Request(url),
      url,
      ctx,
      { buildId: "deploy-v1" },
      async () => browseHtmlResponse("v1-html"),
    );
    expect(await v1.text()).toContain("v1-html");
    await Promise.all(pending.splice(0));

    // Same URL on deploy-v2 must MISS rather than serving v1 hydration HTML.
    const v2Hit = await matchEdgeAnswer(
      new Request(url),
      url,
      ctx,
      { buildId: "deploy-v2" },
      async () => browseHtmlResponse("v2-html"),
    );
    expect(v2Hit).toBeNull();
  });
});
