// @vitest-environment node
import { readFileSync } from "node:fs";
import {
  computeCacheBustingSearchParam,
  computeLegacyCacheBustingSearchParam,
} from "next/dist/shared/lib/router/utils/cache-busting-search-param";
import { describe, expect, it } from "vitest";
import { RELEVANCE_ROTATION_POOL } from "~/features/browse/catalog";
import { RELEVANT_BROWSE_INDEX_SIZE } from "~/server/storage/browse-diagrams";
import {
  CRON_ROUTES,
  RUN_LOCAL_HEADER,
  WARM_SECRET_HEADER,
  anonymousCredentialStatusAnswer,
  asksToRunLocal,
  deployWarmIndexPages,
  deployWarmMinute,
  warmSchedule,
  warmRepositoryPath,
  hasValidRscCacheBuster,
  nextRscCacheBuster,
  browsePageEdgeKey,
  browsePageEdgeVariant,
  containerRefusal,
  interruptedLayout,
  edgeAnswerKey,
  edgeDecision,
  edgeMayGoDirectToServer,
  isAuthorizedWarmRequest,
  isEdgeCachedBrowsePage,
  runsWhereTheVisitorIs,
  sameText,
  isPagePath,
  isSharedCacheRequest,
  matchesEtag,
  posthogProxyHeaders,
  posthogProxyUrl,
  sharedLifetime,
  isContainerPath,
  isInternalContainerPath,
  isScannerPath,
  platformHeaders,
  visitorCacheControl,
} from "./cloudflare-edge";

const SITE = new URL("https://gitdiagram.com/vercel/next.js");

describe("platformHeaders", () => {
  it("fills Vercel-style geolocation from Cloudflare", () => {
    const headers = platformHeaders(
      new Headers({ "cf-connecting-ip": "203.0.113.7", accept: "text/html" }),
      {
        country: "FR",
        regionCode: "IDF",
        city: "Saint-Rémy",
        latitude: "48.70650",
        longitude: "2.07140",
      },
      SITE,
    );
    expect(headers.get("x-vercel-ip-country")).toBe("FR");
    expect(headers.get("x-vercel-ip-country-region")).toBe("IDF");
    expect(decodeURIComponent(headers.get("x-vercel-ip-city") ?? "")).toBe(
      "Saint-Rémy",
    );
    expect(headers.get("x-vercel-ip-latitude")).toBe("48.70650");
    expect(headers.get("x-vercel-ip-longitude")).toBe("2.07140");
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(headers.get("x-real-ip")).toBe("203.0.113.7");
    expect(headers.get("accept")).toBe("text/html");
  });

  it("drops a caller's own platform headers", () => {
    const headers = platformHeaders(
      new Headers({
        "x-vercel-ip-country": "US",
        "x-vercel-ip-country-region": "CA",
        "x-vercel-ip-city": "San%20Francisco",
        "x-forwarded-for": "1.2.3.4, 5.6.7.8",
        "x-real-ip": "1.2.3.4",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "http",
        "cf-connecting-ip": "198.51.100.9",
      }),
      { country: "IN" },
      SITE,
    );
    expect(headers.get("x-forwarded-host")).toBe("gitdiagram.com");
    expect(headers.get("x-forwarded-proto")).toBe("https");
    expect(headers.get("x-vercel-ip-country")).toBe("IN");
    expect(headers.get("x-vercel-ip-country-region")).toBeNull();
    expect(headers.get("x-vercel-ip-city")).toBeNull();
    expect(headers.get("x-forwarded-for")).toBe("198.51.100.9");
    expect(headers.get("x-real-ip")).toBe("198.51.100.9");
  });

  it("names the caller's network by Cloudflare's word only", () => {
    const network = (cf: object | undefined) =>
      platformHeaders(
        new Headers({ "x-gitdiagram-network": "1" }),
        cf,
        SITE,
      ).get("x-gitdiagram-network");
    expect(network({ asn: 132203 })).toBe("132203");
    expect(network({ asn: "132203" })).toBeNull();
    expect(network({})).toBeNull();
    expect(network(undefined)).toBeNull();
  });

  it("names the site on a request that came without a Host header", () => {
    // The site's own warm-ups: `new Request(url, { headers })` over a service
    // binding. The page cache's background refresh is addressed with this.
    expect(platformHeaders(new Headers(), undefined, SITE).get("host")).toBe(
      "gitdiagram.com",
    );
    expect(
      platformHeaders(
        new Headers({ host: "evil.example" }),
        undefined,
        SITE,
      ).get("host"),
    ).toBe("gitdiagram.com");
  });

  it("leaves the place empty when Cloudflare does not know it", () => {
    const headers = platformHeaders(
      new Headers({
        "x-vercel-ip-country": "US",
        "x-forwarded-for": "1.1.1.1",
      }),
      { country: "T1", latitude: "nope", longitude: "2" },
      SITE,
    );
    expect(headers.get("x-vercel-ip-country")).toBeNull();
    expect(headers.get("x-vercel-ip-latitude")).toBeNull();
    expect(headers.get("x-forwarded-for")).toBeNull();
    expect(
      platformHeaders(new Headers(), undefined, SITE).has("x-real-ip"),
    ).toBe(false);
  });
});

describe("isContainerPath", () => {
  it("names only the routes that need ffmpeg or Chromium", () => {
    expect(isContainerPath("/api/video/generate")).toBe(true);
    expect(isContainerPath("/api/video/render")).toBe(true);
    expect(isContainerPath("/api/video/render/segment/")).toBe(true);
    expect(isContainerPath("/api/internal/diagram-layout")).toBe(true);
    expect(isContainerPath("/api/diagram-layout/acme/demo")).toBe(false);
    expect(isContainerPath("/api/video")).toBe(false);
    expect(isContainerPath("/api/video/file")).toBe(false);
    expect(isContainerPath("/api/video/catalog")).toBe(false);
    expect(isContainerPath("/api/generate/stream")).toBe(false);
  });
});

describe("interruptedLayout", () => {
  const path = "/api/internal/diagram-layout";
  const closed = JSON.stringify({
    ok: false,
    error: "Protocol error (Runtime.callFunctionOn): Target closed",
  });

  it.each([
    closed,
    "Error proxying request to container: The container just exited",
    "Failed to start container: The container is not running",
    "Container suddenly disconnected, try again",
  ])("recognizes an interrupted layout: %s", async (body) => {
    const response = new Response(body, { status: 500 });
    expect(await interruptedLayout(path + "/", response)).toBe(true);
  });

  it("leaves failed diagrams, busy replies and other jobs intact", async () => {
    for (const [route, status, body] of [
      [path, 500, JSON.stringify({ error: "The diagram has no parts." })],
      [path, 503, closed],
      [path, 422, closed],
      ["/api/video/generate", 500, closed],
      ["/api/video/render", 500, closed],
      ["/api/internal/browse-index/drain", 500, closed],
    ] as const) {
      const response = new Response(body, { status });
      expect(await interruptedLayout(route, response)).toBe(false);
      expect(await response.text()).toBe(body);
    }
  });
});

describe("CRON_ROUTES", () => {
  it("has a route for every cron in wrangler.jsonc, and no others", () => {
    const wrangler = readFileSync("wrangler.jsonc", "utf8");
    const crons = /"crons":\s*\[([^\]]*)\]/.exec(wrangler)?.[1] ?? "";
    const schedules = [...crons.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(Object.keys(CRON_ROUTES).sort()).toEqual(schedules.sort());
  });
});

describe("edgeDecision", () => {
  it("rate-limits the generation routes", () => {
    expect(edgeDecision("/api/generate/stream")).toEqual({
      action: "limit",
      limit: "LIMIT_GENERATE_STREAM",
    });
    expect(edgeDecision("/api/diagram-state")).toEqual({
      action: "limit",
      limit: "LIMIT_DIAGRAM_STATE",
    });
    expect(edgeDecision("/api/video")).toBeNull();
    const wrangler = readFileSync("wrangler.jsonc", "utf8");
    for (const path of ["stream", "cancel"]) {
      const decision = edgeDecision(`/api/generate/${path}`);
      expect(decision?.action).toBe("limit");
      if (decision?.action === "limit")
        expect(wrangler).toContain(`"${decision.limit}"`);
    }
  });

  it("holds a route to the same limit however its address is written", () => {
    const limit = edgeDecision("/api/video/render");
    expect(limit).toEqual({ action: "limit", limit: "LIMIT_VIDEO_START" });
    for (const path of [
      "/api/video/render/",
      "/api/video/render//",
      "//api/video//render",
      "/api/video/%72ender",
    ])
      expect(edgeDecision(path)).toEqual(limit);
    expect(edgeDecision("/api/video/%")).toBeNull();
    expect(edgeDecision("/")).toBeNull();
  });

  it("treats the comparison pages as the site's own, not repositories", () => {
    expect(edgeDecision("/compare/deepwiki")).toBeNull();
    expect(edgeDecision("/compare/madge")).toBeNull();
    expect(edgeDecision("/compare/mermaid")).toBeNull();
    expect(edgeDecision("/compare/mermaid.md")).toBeNull();
    expect(edgeDecision("/compare/mermaid/llms.txt")).toBeNull();
    // Any other /compare/ path is not a page (and not a repository).
    for (const path of [
      "/compare/nope",
      "/compare/deepwiki/video",
      "/compare/a/b/c",
    ])
      expect(edgeDecision(path)).toEqual({ action: "missing" });
  });

  it("treats the situation guides as the site's own, not repositories", () => {
    expect(edgeDecision("/guides/understand-a-monorepo")).toBeNull();
    expect(edgeDecision("/guides/legacy-codebase")).toBeNull();
    expect(edgeDecision("/guides/legacy-codebase.md")).toBeNull();
    expect(edgeDecision("/guides/legacy-codebase/llms.txt")).toBeNull();
    for (const path of ["/guides/nope", "/guides/legacy-codebase/video"])
      expect(edgeDecision(path)).toEqual({ action: "missing" });
  });

  it("holds a repository's page and social picture to one limit, whoever asks", () => {
    for (const path of [
      "/vercel/next.js",
      "/vercel/next.js/",
      "/vercel/next.js/opengraph-image",
      "/a/b",
      "/a/b/opengraph-image",
    ]) {
      expect(edgeDecision(path)?.action).toBe("limit");
      // A verified crawler is never held back.
      expect(edgeDecision(path, true)).toBeNull();
    }
    for (const path of [
      "/",
      "/videos",
      "/vercel/next.js/video",
      "/sitemap/0.xml",
      "/api/video",
      "/a/b/diagram.png",
    ])
      expect(edgeDecision(path)).toBeNull();
  });

  it("limits repository pages per address, except for verified crawlers", () => {
    const limited = { action: "limit", limit: "LIMIT_REPO_PAGE" };
    expect(edgeDecision("/a/b")).toEqual(limited);
    expect(edgeDecision("/a/b.md")).toEqual(limited);
    expect(edgeDecision("/a/b/opengraph-image")).toEqual(limited);
    expect(edgeDecision("/a/b", true)).toBeNull();
    for (const path of [
      "/",
      "/browse",
      "/videos",
      "/a/b/video",
      "/api/video",
      "/sitemap/0.xml",
      "/out/sent",
      "/mcp-app/view.js",
    ])
      expect(edgeDecision(path)).toBeNull();
    expect(readFileSync("wrangler.jsonc", "utf8")).toContain(
      '"LIMIT_REPO_PAGE"',
    );
  });

  it("answers scanner paths without the app", () => {
    for (const path of [
      "/wp-login.php",
      "/.env",
      "/.git/config",
      "/.aws/credentials",
      "/s3/.aws/config",
      "/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php",
      "/wp-content/plugins/forminator/forminator.php",
      "/index.PHP",
      "/cgi-bin/luci/stok.cgi",
    ]) {
      expect(isScannerPath(path)).toBe(true);
      expect(edgeDecision(path)).toEqual({ action: "missing" });
    }
    for (const path of [
      "/",
      "/robots.txt",
      "/.well-known/openai-apps-challenge",
      "/owner/.github",
      "/owner/tool.php",
      "/owner/repo",
      "/owner/repo/video",
      "/owner/repo/opengraph-image",
      "/owner/repo.md",
      "/api/video/file",
      "/api/internal/.x/y",
      "/_next/static/chunks/a.js",
      "/wp-json/wp/v2/pages",
    ])
      expect(isScannerPath(path)).toBe(false);
  });
});

describe("visitorCacheControl", () => {
  it("keeps the platform cache's directives away from visitors", () => {
    expect(
      visitorCacheControl("s-maxage=300, stale-while-revalidate=31535700"),
    ).toBe("public, max-age=0, must-revalidate");
    expect(
      visitorCacheControl(
        "public, max-age=0, s-maxage=60, stale-while-revalidate=600",
      ),
    ).toBe("public, max-age=0");
  });

  it("leaves everything else alone", () => {
    for (const value of [
      "public, max-age=300, stale-while-revalidate=86400",
      "no-store",
      "private, no-cache, no-store, max-age=0, must-revalidate",
      "public, max-age=31536000, immutable",
    ])
      expect(visitorCacheControl(value)).toBe(value);
  });
});

describe("containerRefusal", () => {
  const url = new URL("https://gitdiagram.com/api/video/generate");
  it("lets a same-origin POST through to a container", () => {
    expect(
      containerRefusal("POST", url.pathname, "https://gitdiagram.com", url),
    ).toBeNull();
    // Segment jobs are signed; the router checks them.
    expect(
      containerRefusal("POST", "/api/video/render/segment", null, url),
    ).toBeNull();
  });

  it("answers what the route would, without waking a container", () => {
    expect(containerRefusal("GET", url.pathname, null, url)).toEqual({
      status: 405,
    });
    expect(containerRefusal("POST", url.pathname, null, url)).toEqual({
      status: 403,
      error: "Video generation must come from GitDiagram.",
    });
    expect(
      containerRefusal(
        "POST",
        "/api/video/render",
        "https://evil.example",
        url,
      ),
    ).toEqual({
      status: 403,
      error: "Video downloads must come from GitDiagram.",
    });
    expect(
      containerRefusal("POST", url.pathname, "not a url", url)?.status,
    ).toBe(403);
  });
});

describe("sharedLifetime", () => {
  const lifetime = (headers: Record<string, string>, status = 200) =>
    sharedLifetime(status, new Headers(headers));

  it("reads s-maxage and stale-while-revalidate", () => {
    expect(
      lifetime({
        "cache-control":
          "public, max-age=0, s-maxage=60, stale-while-revalidate=600",
      }),
    ).toEqual({ fresh: 60, stale: 600 });
    expect(
      lifetime({
        "cache-control":
          "public, max-age=31536000, s-maxage=31536000, immutable",
      }),
    ).toEqual({ fresh: 31536000, stale: 0 });
  });

  it("prefers CDN-Cache-Control", () => {
    expect(
      lifetime({
        "cache-control": "public, max-age=60",
        "cdn-cache-control": "public, max-age=60, stale-while-revalidate=600",
      }),
    ).toEqual({ fresh: 60, stale: 600 });
    // Its s-maxage before its max-age, and neither from Cache-Control.
    expect(
      lifetime({
        "cache-control": "public, s-maxage=5, stale-while-revalidate=5",
        "cdn-cache-control": "public, max-age=60, s-maxage=90",
      }),
    ).toEqual({ fresh: 90, stale: 0 });
  });

  it.each([
    [{ "cache-control": "public, max-age=3600" }],
    [{ "cache-control": "s-maxage=60", "cdn-cache-control": "private" }],
    [
      {
        "cache-control": "s-maxage=60",
        "cdn-cache-control": "no-store, max-age=60",
      },
    ],
    [{ "cache-control": "s-maxage=60", "cdn-cache-control": "" }],
    [
      {
        "cache-control": "s-maxage=60",
        "cdn-cache-control": "s-maxage=0, max-age=60",
      },
    ],
    [{ "cache-control": "no-store" }],
    [{ "cache-control": "private, s-maxage=60" }],
    [{ "cache-control": "public, s-maxage=0" }],
    [{ "cache-control": "s-maxage=60", "set-cookie": "gd_visitor=1" }],
    [{ "cache-control": "no-store", "cdn-cache-control": "max-age=60" }],
    [{}],
  ])("keeps nothing for %o", (headers) => {
    expect(lifetime(headers as Record<string, string>)).toBeNull();
  });

  it("keeps only successful answers", () => {
    expect(lifetime({ "cache-control": "s-maxage=60" }, 404)).toBeNull();
    expect(lifetime({ "cache-control": "s-maxage=60" }, 206)).toBeNull();
  });
});

describe("isSharedCacheRequest", () => {
  const shared = (
    method: string,
    path: string,
    headers: Record<string, string> = {},
  ) => isSharedCacheRequest(method, path, new Headers(headers));

  it("admits plain reads of API routes", () => {
    expect(shared("GET", "/api/video")).toBe(true);
    expect(shared("GET", "/api/video/file", { cookie: "gd_visitor=1" })).toBe(
      true,
    );
  });

  it("leaves everything else to the route", () => {
    expect(shared("POST", "/api/video")).toBe(false);
    expect(shared("HEAD", "/api/video")).toBe(false);
    expect(shared("GET", "/acme/demo")).toBe(false);
    expect(shared("GET", "/api/internal/revalidate")).toBe(false);
    expect(shared("GET", "/api/admin/state")).toBe(false);
    expect(shared("GET", "/api/video", { authorization: "Bearer x" })).toBe(
      false,
    );
    expect(shared("GET", "/api/video/file", { range: "bytes=0-" })).toBe(false);
  });
});

describe("edgeAnswerKey", () => {
  it("ignores the order of query parameters, not their values", () => {
    const key = (address: string) => edgeAnswerKey(new URL(address));
    expect(key("https://gitdiagram.com/api/video?username=a&repo=b")).toBe(
      key("https://gitdiagram.com/api/video?repo=b&username=a"),
    );
    expect(key("https://gitdiagram.com/api/video?username=a&repo=b")).not.toBe(
      key("https://gitdiagram.com/api/video?username=A&repo=b"),
    );
    expect(key("https://gitdiagram.com/api/video?username=a&repo=b")).not.toBe(
      key("https://perf.gitdiagram.com/api/video?username=a&repo=b"),
    );
    expect(key("https://gitdiagram.com/api/video/catalog")).toBe(
      "http://edge-answers.local/gitdiagram.com/api/video/catalog",
    );
  });
});

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("isEdgeCachedBrowsePage, browsePageEdgeKey, and edgeMayGoDirectToServer", () => {
  const canCache = (
    path: string,
    headers: Record<string, string> = { "user-agent": BROWSER_UA },
    method = "GET",
  ) =>
    isEdgeCachedBrowsePage(
      method,
      new URL(path, "https://gitdiagram.com"),
      new Headers(
        "user-agent" in headers
          ? headers
          : { "user-agent": BROWSER_UA, ...headers },
      ),
    );
  const key = (
    path: string,
    options: { buildId?: string; now?: number; sponsorSlot?: string } = {},
  ) =>
    browsePageEdgeKey(new URL(path, "https://gitdiagram.com"), {
      buildId: options.buildId ?? "build-1",
      now: options.now ?? Date.parse("2026-12-01T14:30:00.000Z"),
      sponsorSlot: options.sponsorSlot,
    });

  it("caches only exact canonical unfiltered /browse HTML URLs up to page 50", () => {
    expect(canCache("/browse")).toBe(true);
    expect(canCache("/browse?page=2")).toBe(true);
    expect(canCache("/browse?sort=recent_desc")).toBe(true);
    expect(canCache("/browse?sort=recent_desc&page=50")).toBe(true);
    expect(canCache("/browse?sort=stars_desc&minStars=100&page=50")).toBe(true);
  });

  it("rejects extra query params, aliases, redundant defaults, wrong param order, and trailing slashes", () => {
    expect(canCache("/browse?utm_source=x")).toBe(false);
    expect(canCache("/browse?page=2&fbclid=abc")).toBe(false);
    expect(canCache("/browse?sort=newest")).toBe(false);
    expect(canCache("/browse?sort=relevance")).toBe(false);
    expect(canCache("/browse?page=1")).toBe(false);
    expect(canCache("/browse?page=2&sort=stars_desc")).toBe(false);
    expect(canCache("/browse/")).toBe(false);
  });

  it("skips HTML caching for search crawlers, link-preview bots, and missing User-Agent", () => {
    for (const ua of [
      "",
      "Twitterbot/1.0",
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      "LinkedInBot/1.0",
      "facebookexternalhit/1.1",
      "WhatsApp/2.23.20.0",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mediapartners-Google",
      "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
      "curl/8.5.0",
    ]) {
      expect(
        isEdgeCachedBrowsePage(
          "GET",
          new URL("https://gitdiagram.com/browse"),
          ua ? new Headers({ "user-agent": ua }) : new Headers(),
        ),
      ).toBe(false);
    }
  });

  it("skips searches, deep pages, invalid RSC headers, auth, and non-GET", () => {
    expect(canCache("/browse?q=react")).toBe(false);
    expect(canCache("/browse?page=51")).toBe(false);
    expect(canCache("/browse?sort=recent_desc&page=101")).toBe(false);
    // Without rsc: 1, prefetch header alone is not cached.
    expect(canCache("/browse", { "next-router-prefetch": "1" })).toBe(false);
    expect(canCache("/browse", { rsc: "2" })).toBe(false);
    expect(canCache("/browse", { authorization: "Bearer x" })).toBe(false);
    expect(canCache("/browse", { cookie: "__prerender_bypass=1" })).toBe(false);
    expect(canCache("/browse", {}, "POST")).toBe(false);
    expect(canCache("/videos")).toBe(false);
  });

  it("caches /browse App Router RSC navigations and prefetches with state-tree classification", () => {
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
    const fromBrowsePage1Tree = encodeURIComponent(
      JSON.stringify([
        "",
        {
          children: [
            "browse",
            { children: ["__PAGE__", {}, null, null, null, ""] },
            null,
            null,
          ],
        },
        null,
        null,
      ]),
    );
    const variantOf = (path: string, headers: Record<string, string>) =>
      browsePageEdgeVariant(
        "GET",
        new URL(path, "https://gitdiagram.com"),
        new Headers({ "user-agent": BROWSER_UA, ...headers }),
      );

    // Clicking Browse from home or any repo page shares ONE canonical variant!
    expect(
      variantOf("/browse?_rsc=abc12", {
        rsc: "1",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBe("rsc:from-other");
    expect(
      variantOf("/browse?_rsc=def34", {
        rsc: "1",
        "next-router-state-tree": fromRepoTree,
      }),
    ).toBe("rsc:from-other");
    expect(
      variantOf("/browse?sort=stars_desc&_rsc=xyz", {
        rsc: "1",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBe("rsc:from-other");
    expect(variantOf("/browse?_rsc=abc", { rsc: "1" })).toBe("rsc:root");
    // Paging within /browse produces from-browse variant; same-URL no-op is skipped.
    expect(
      variantOf("/browse?page=2&_rsc=abc", {
        rsc: "1",
        "next-router-state-tree": fromBrowsePage1Tree,
      }),
    ).toBe("rsc:from-browse");
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-router-state-tree": fromBrowsePage1Tree,
      }),
    ).toBeNull();
    // Prefetch and segment prefetch get their own variants.
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-router-prefetch": "1",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBe("rsc-prefetch:from-other");
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-router-prefetch": "1",
        "next-router-segment-prefetch": "/_tree",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBe("rsc-seg:/_tree:from-other");
    // Next only asks for a segment in the static prefetch mode; the runtime
    // modes (rendered with the request's cookies) and development refreshes
    // are never kept.
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-router-segment-prefetch": "/_tree",
      }),
    ).toBeNull();
    for (const mode of ["2", "3", "4", "0", "yes"])
      expect(
        variantOf("/browse?_rsc=abc", {
          rsc: "1",
          "next-router-prefetch": mode,
          "next-router-state-tree": fromHomeTree,
        }),
        mode,
      ).toBeNull();
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-hmr-refresh": "1",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBeNull();
    // Extra non-_rsc params, searches, malformed trees, and metadata-only are rejected.
    expect(
      variantOf("/browse?utm_source=x&_rsc=abc", {
        rsc: "1",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBeNull();
    expect(
      variantOf("/browse?q=react&_rsc=abc", {
        rsc: "1",
        "next-router-state-tree": fromHomeTree,
      }),
    ).toBeNull();
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-router-state-tree": "{not-json",
      }),
    ).toBeNull();
    expect(
      variantOf("/browse?_rsc=abc", {
        rsc: "1",
        "next-router-state-tree": encodeURIComponent(
          JSON.stringify(["", {}, null, "metadata-only"]),
        ),
      }),
    ).toBeNull();
  });

  it("includes buildId in browsePageEdgeKey so deploys do not reuse previous release HTML", () => {
    const t = Date.parse("2026-12-01T14:30:00.000Z");
    const first = key("/browse", { buildId: "build-a", now: t });
    const second = key("/browse", { buildId: "build-b", now: t });
    expect(first).not.toBe(second);
    expect(first).toContain("/build-a/");
    expect(second).toContain("/build-b/");
  });

  it("scopes browsePageEdgeKey by paid sponsor rotation slot and campaign transitions", () => {
    const beforeHour = Date.parse("2026-12-01T14:59:59.999Z");
    const afterHour = Date.parse("2026-12-01T15:00:00.000Z");
    expect(key("/browse", { now: beforeHour })).not.toBe(
      key("/browse", { now: afterHour }),
    );
    // Same hour keeps the same key.
    expect(
      key("/browse", { now: Date.parse("2026-12-01T14:00:00.000Z") }),
    ).toBe(key("/browse", { now: beforeHour }));
    // Campaign rollover (nango/meteorops -> sentry/temporal at 2026-12-19T05:00:00Z).
    const beforeRollover = Date.parse("2026-12-19T04:59:59.999Z");
    const atRollover = Date.parse("2026-12-19T05:00:00.000Z");
    expect(key("/browse", { now: beforeRollover })).not.toBe(
      key("/browse", { now: atRollover }),
    );
  });

  it("keeps edge-cached /browse HTML and RSC out of the generic direct-page path", () => {
    const direct = (path: string, headers: Record<string, string> = {}) =>
      edgeMayGoDirectToServer(
        "GET",
        new URL(path, "https://gitdiagram.com"),
        new Headers({ "user-agent": BROWSER_UA, ...headers }),
      );
    expect(direct("/browse")).toBe(false);
    expect(direct("/browse?sort=stars_desc")).toBe(false);
    expect(direct("/browse?sort=recent_desc")).toBe(false);
    expect(direct("/browse?sort=recent_desc&page=2")).toBe(false);
    expect(direct("/browse?sort=recent_desc&page=100")).toBe(false);
    // Edge-cached /browse RSC uses withEdgeAnswers direct path, not answerFromEntry.
    expect(direct("/browse?sort=recent_desc", { rsc: "1" })).toBe(false);
    // Non-canonical (e.g. utm_source) /browse still goes direct.
    expect(direct("/browse?utm_source=x")).toBe(true);
    expect(direct("/")).toBe(true);
    expect(direct("/acme/demo")).toBe(true);
  });
});

describe("matchesEtag", () => {
  it("compares weakly, across a list", () => {
    expect(matchesEtag('"abc"', '"abc"')).toBe(true);
    expect(matchesEtag('W/"abc"', '"abc"')).toBe(true);
    expect(matchesEtag('"abc"', 'W/"abc"')).toBe(true);
    expect(matchesEtag('"x", W/"abc"', '"abc"')).toBe(true);
    expect(matchesEtag("*", '"abc"')).toBe(true);
  });

  it("does not match another tag, a missing one or a malformed one", () => {
    expect(matchesEtag('"abd"', '"abc"')).toBe(false);
    expect(matchesEtag(null, '"abc"')).toBe(false);
    expect(matchesEtag('"abc"', null)).toBe(false);
    expect(matchesEtag("abc", "abc")).toBe(false);
  });
});

describe("the browse index drain on a container", () => {
  it("goes to a container, as a GET only the cron's token opens", () => {
    const url = new URL(
      "https://gitdiagram.com/api/internal/browse-index/drain",
    );
    expect(isContainerPath(url.pathname)).toBe(true);
    expect(isInternalContainerPath(url.pathname)).toBe(true);
    expect(containerRefusal("GET", url.pathname, null, url)).toBeNull();
    expect(containerRefusal("POST", url.pathname, null, url)).toEqual({
      status: 405,
    });
    expect(isInternalContainerPath("/api/video/generate")).toBe(false);
  });
});

describe("runsWhereTheVisitorIs", () => {
  const local = (method: string, path: string) =>
    runsWhereTheVisitorIs(method, new URL(path, "https://gitdiagram.com"));

  it("keeps diagram runs out of the placed server", () => {
    expect(local("POST", "/api/generate/stream")).toBe(true);
    expect(local("POST", "/api/generate/stream/")).toBe(true);
    expect(local("GET", "/api/generate/stream")).toBe(false);
    expect(local("POST", "/api/generate/cancel")).toBe(false);
  });

  it("the relevance list is as long as the rotation pool", () => {
    expect(RELEVANT_BROWSE_INDEX_SIZE).toBe(RELEVANCE_ROTATION_POOL);
  });

  it("keeps what loads the whole browse index out of it", () => {
    expect(local("GET", "/api/internal/browse-index/drain")).toBe(true);
    expect(local("GET", "/api/internal/video-payments/sweep")).toBe(true);
    expect(local("POST", "/mcp")).toBe(true);
    expect(local("GET", "/sitemap/0.xml")).toBe(true);
    expect(local("GET", "/sitemap-0.xml")).toBe(true);
  });

  it("runs every browse page and search on the warm placed server (its compact copy of the index fits)", () => {
    expect(local("GET", "/browse?q=next")).toBe(false);
    expect(local("GET", "/browse?minStars=100")).toBe(false);
    expect(local("GET", "/browse?page=51")).toBe(false);
    expect(local("GET", "/browse?sort=stars_desc&page=51")).toBe(false);
    expect(local("GET", "/browse?sort=recent_desc&page=101")).toBe(false);
    expect(local("GET", "/browse?sort=name_asc")).toBe(false);
    expect(local("GET", "/browse?sort=stars_asc")).toBe(false);
    expect(local("GET", "/browse?sort=recent_asc")).toBe(false);
    expect(local("GET", "/api/browse-index?q=next&_rsc=1")).toBe(false);
    expect(local("GET", "/api/browse-index?page=51")).toBe(false);
    expect(local("GET", "/api/browse-index?sort=stars_desc&page=51")).toBe(
      false,
    );
    expect(local("GET", "/api/browse-index?sort=recent_desc&page=101")).toBe(
      false,
    );
  });

  it("runs plain browse pages, repository pages and ordinary APIs on the placed server", () => {
    expect(local("GET", "/browse")).toBe(false);
    expect(local("GET", "/api/browse-index")).toBe(false);
    expect(local("GET", "/")).toBe(false);
    expect(local("GET", "/acme/demo")).toBe(false);
    expect(local("POST", "/api/diagram-state")).toBe(false);
    expect(local("GET", "/api/video?username=a&repo=b")).toBe(false);
    expect(local("GET", "/api/internal/warm")).toBe(false);
    expect(local("GET", "/sitemap.xml")).toBe(false);
    expect(local("GET", "/mcp-app/diagram-view.js")).toBe(false);
  });
});

describe("the two server Workers", () => {
  // wrangler.server-local.jsonc is wrangler.server.jsonc where the visitor
  // is: the same bindings and settings, another name, no placement.
  const config = (file: string) =>
    JSON.parse(
      readFileSync(file, "utf8")
        .replace(/^\s*\/\/.*$/gm, "")
        .replace(/,(\s*[}\]])/g, "$1"),
    ) as Record<string, unknown>;

  it("differ only in name, placement and the placed one's manifest-only browse index", () => {
    const {
      name,
      placement,
      vars: placedVars,
      ...placed
    } = config("wrangler.server.jsonc");
    const {
      name: localName,
      vars: localVars,
      ...local
    } = config("wrangler.server-local.jsonc");
    expect(name).toBe("gitdiagram-server");
    expect(localName).toBe("gitdiagram-server-local");
    expect(placement).toBeDefined();
    expect(local).toEqual(placed);
    // The placed server never reads the whole browse index (128 MB); the
    // local copy does, for what the manifest lacks.
    const { BROWSE_INDEX_MANIFEST_ONLY, ...sharedVars } = placedVars as Record<
      string,
      string
    >;
    expect(BROWSE_INDEX_MANIFEST_ONLY).toBe("1");
    expect(localVars).toEqual(sharedVars);
  });

  it("the edge Worker counts repository pages on the site's Worker's limiter", () => {
    const limiter = (file: string) =>
      (
        config(file).ratelimits as { name: string; namespace_id: string }[]
      ).find(({ name }) => name === "LIMIT_REPO_PAGE");
    expect(limiter("wrangler.edge.jsonc")).toEqual(limiter("wrangler.jsonc"));
    expect(config("wrangler.edge.jsonc").services).toEqual([
      { binding: "SITE", service: "gitdiagram" },
      { binding: "SERVER", service: "gitdiagram-server" },
    ]);
    // The routes are the edge Worker's (scripts/cf-routes.mjs); a Worker
    // that listed them would fight it for them at every deploy.
    expect(config("wrangler.jsonc").routes).toBeUndefined();
    expect(config("wrangler.edge.jsonc").routes).toBeUndefined();
  });

  it("are both bound in the site's Worker", () => {
    const services = config("wrangler.jsonc").services as {
      binding: string;
      service: string;
    }[];
    expect(services).toEqual(
      expect.arrayContaining([
        { binding: "SERVER", service: "gitdiagram-server" },
        { binding: "SERVER_LOCAL", service: "gitdiagram-server-local" },
      ]),
    );
  });
});

describe("posthogProxyUrl, posthogProxyHeaders, and warm bypass", () => {
  it("maps /phx9a/static/* to us-assets.i.posthog.com and everything else to us.i.posthog.com", () => {
    expect(
      posthogProxyUrl(
        new URL("https://gitdiagram.com/phx9a/static/array.js?v=1"),
      )?.toString(),
    ).toBe("https://us-assets.i.posthog.com/static/array.js?v=1");
    expect(
      posthogProxyUrl(
        new URL("https://gitdiagram.com/phx9a/decide/?v=3"),
      )?.toString(),
    ).toBe("https://us.i.posthog.com/decide/?v=3");
    expect(
      posthogProxyUrl(new URL("https://gitdiagram.com/phx9a/e/"))?.toString(),
    ).toBe("https://us.i.posthog.com/e/");
    expect(
      posthogProxyUrl(new URL("https://gitdiagram.com/phx9a"))?.toString(),
    ).toBe("https://us.i.posthog.com/");
    expect(
      posthogProxyUrl(new URL("https://gitdiagram.com/phx9a-other/e")),
    ).toBeNull();
    expect(
      posthogProxyUrl(new URL("https://gitdiagram.com/browse")),
    ).toBeNull();
  });

  it("forwards visitor IP for PostHog GeoIP and strips first-party auth/operator cookies", () => {
    const url = new URL("https://gitdiagram.com/phx9a/e/");
    const headers = posthogProxyHeaders(
      new Headers({
        host: "gitdiagram.com",
        "cf-connecting-ip": "203.0.113.42",
        "cf-ray": "ray-1",
        "content-type": "application/json",
        cookie:
          "ph_abc=1; gitdiagram_github_pat=ghp_secret; __Host-gd_admin=tok; gd_visitor=v1; gd_admin=devtok",
        [WARM_SECRET_HEADER]: "s3cret",
      }),
      { country: "CA", city: "Ancaster" },
      url,
    );
    expect(headers.get("host")).toBeNull();
    expect(headers.get("cf-connecting-ip")).toBeNull();
    expect(headers.get("cf-ray")).toBeNull();
    expect(headers.get(WARM_SECRET_HEADER)).toBeNull();
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.42");
    expect(headers.get("x-real-ip")).toBe("203.0.113.42");
    expect(headers.get("x-forwarded-host")).toBe("gitdiagram.com");
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("sends PostHog no credentials of ours", () => {
    const headers = posthogProxyHeaders(
      new Headers({
        authorization: "Bearer tok",
        "cf-access-jwt-assertion": "jwt",
        cookie: "CF_Authorization=jwt; ph_abc=1",
        "user-agent": "Mozilla/5.0",
      }),
      undefined,
      new URL("https://gitdiagram.com/phx9a/e/"),
    );
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("cf-access-jwt-assertion")).toBeNull();
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("user-agent")).toBe("Mozilla/5.0");
  });

  it("never proxies to a host other than PostHog's", () => {
    for (const path of [
      "/phx9a//evil.example/x",
      "/phx9a//evil.example",
      "/phx9a/\\evil.example/x",
      "/phx9a/static//evil.example/x",
    ]) {
      const target = posthogProxyUrl(new URL(`https://gitdiagram.com${path}`));
      expect(
        target === null ||
          target.origin === "https://us.i.posthog.com" ||
          target.origin === "https://us-assets.i.posthog.com",
      ).toBe(true);
    }
  });

  it("takes a secret for another only when every character is the same", () => {
    expect(sameText("Bearer s3cret", "Bearer s3cret")).toBe(true);
    for (const given of ["", "Bearer s3creT", "bearer s3cret", "Bearer s3cre"])
      expect(sameText(given, "Bearer s3cret")).toBe(false);
  });

  it("verifies warm-up bypass secret in constant time and strips it from platformHeaders", () => {
    expect(
      isAuthorizedWarmRequest(
        new Headers({ [WARM_SECRET_HEADER]: "secret-123" }),
        "secret-123",
      ),
    ).toBe(true);
    expect(
      isAuthorizedWarmRequest(
        new Headers({ [WARM_SECRET_HEADER]: "wrong" }),
        "secret-123",
      ),
    ).toBe(false);
    expect(isAuthorizedWarmRequest(new Headers(), "secret-123")).toBe(false);
    expect(
      isAuthorizedWarmRequest(
        new Headers({ [WARM_SECRET_HEADER]: "secret-123" }),
        undefined,
      ),
    ).toBe(false);
    expect(
      platformHeaders(
        new Headers({ [WARM_SECRET_HEADER]: "secret-123" }),
        undefined,
        SITE,
      ).has(WARM_SECRET_HEADER),
    ).toBe(false);
  });
});

describe("isPagePath", () => {
  it.each([
    "/",
    "/videos",
    "/browse/",
    "/acme/demo",
    "/vercel/next.js",
    "/acme/demo/video",
  ])("%s is a page", (path) => expect(isPagePath(path)).toBe(true));
  it.each([
    "/robots.txt",
    "/llms.txt",
    "/acme/demo/opengraph-image",
    "/acme/demo/diagram.png",
    "/acme/demo/tree/main",
    "/sitemap/0.xml/x/y",
  ])("%s is not", (path) => expect(isPagePath(path)).toBe(false));
});

describe("anonymousCredentialStatusAnswer", () => {
  const url = new URL("https://gitdiagram.com/api/credentials");
  const statusReq = (
    headers: Record<string, string> = {},
    body = JSON.stringify({ action: "status" }),
    method = "POST",
  ) =>
    new Request(url, {
      method,
      headers: {
        origin: "https://gitdiagram.com",
        "content-type": "application/json",
        ...headers,
      },
      body: method === "POST" ? body : undefined,
    });

  it("answers anonymous same-origin status checks at the edge", async () => {
    // Cookies that hold no credential (the visitor's id) don't count.
    const res = await anonymousCredentialStatusAnswer(
      statusReq({ cookie: "gd_visitor=v1; gd_sponsor_visitor=s1" }),
      url,
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("cache-control")).toBe("no-store");
    expect(await res?.json()).toEqual({
      ok: true,
      credentials: {
        openaiApiKeyConfigured: false,
        githubPatConfigured: false,
        githubAppConnected: false,
        githubLogin: null,
      },
    });
  });

  it("passes through when any credential cookie, cross-origin, or non-status action is present", async () => {
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ cookie: "gitdiagram_openai_api_key=sk-1" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ cookie: "gitdiagram_github_pat=ghp_1" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ cookie: "gitdiagram_github_connection=sealed" }),
        url,
      ),
    ).toBeNull();
    // Any `gitdiagram_` cookie, wherever it sits, including ones added later.
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ cookie: "gd_visitor=v1; gitdiagram_github_pat=ghp_1" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ cookie: "gitdiagram_some_new_credential=1" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ "content-type": "text/plain" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ origin: "https://evil.example" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({ "sec-fetch-site": "cross-site" }),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq(
          {},
          JSON.stringify({ action: "clear", credential: "github_pat" }),
        ),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(
        statusReq({}, JSON.stringify({ action: "status", extra: 1 })),
        url,
      ),
    ).toBeNull();
    expect(
      await anonymousCredentialStatusAnswer(statusReq({}, "", "GET"), url),
    ).toBeNull();
  });
});

describe("RSC cache-busting (`_rsc`), as Next.js 16.5 checks it", () => {
  const tree = encodeURIComponent(
    JSON.stringify([
      "",
      { children: ["__PAGE__", {}, null, null] },
      null,
      null,
    ]),
  );
  const cases: Record<string, string>[] = [
    {},
    { "next-router-state-tree": tree },
    { "next-router-prefetch": "1", "next-router-state-tree": tree },
    { "next-router-prefetch": "1", "next-router-segment-prefetch": "/_tree" },
    { "next-router-prefetch": "3", "next-url": "/fastapi/fastapi" },
    { "next-router-prefetch": "junk", "next-router-state-tree": tree },
  ];

  it("computes the same value as Next's own function", async () => {
    for (const headers of cases) {
      const nodeHeaders = (name: string) => headers[name];
      const routerPrefetch = ["1", "2", "3", "4"].includes(
        headers["next-router-prefetch"] ?? "",
      )
        ? headers["next-router-prefetch"]
        : undefined;
      const ours = await nextRscCacheBuster(new Headers(headers));
      expect(ours.hash, JSON.stringify(headers)).toBe(
        await computeCacheBustingSearchParam(
          routerPrefetch as "1" | undefined,
          nodeHeaders("next-router-segment-prefetch"),
          nodeHeaders("next-router-state-tree"),
          nodeHeaders("next-url"),
        ),
      );
      expect(ours.legacy).toBe(
        computeLegacyCacheBustingSearchParam(
          routerPrefetch as "1" | undefined,
          nodeHeaders("next-router-segment-prefetch"),
          nodeHeaders("next-router-state-tree"),
          nodeHeaders("next-url"),
        ),
      );
    }
  });

  it("accepts only the `_rsc` Next would accept", async () => {
    const headers = new Headers({ rsc: "1", "next-router-state-tree": tree });
    const { hash, legacy } = await nextRscCacheBuster(headers);
    const at = (search: string) =>
      hasValidRscCacheBuster(
        new URL(`https://gitdiagram.com/browse${search}`),
        headers,
      );
    expect(await at(`?_rsc=${hash}`)).toBe(true);
    expect(await at(`?_rsc=${legacy}`)).toBe(true);
    expect(await at("?_rsc=abc12")).toBe(false);
    expect(await at("")).toBe(false);
    // No router headers: Next expects an empty `_rsc`, never none.
    expect(
      await hasValidRscCacheBuster(
        new URL("https://gitdiagram.com/browse?_rsc="),
        new Headers({ rsc: "1" }),
      ),
    ).toBe(true);
  });
});

describe("the placed server's browse pages", () => {
  it("run on the local copy when the placed server asks for them so", () => {
    const at = (path: string, method = "GET", header = "1") =>
      asksToRunLocal(
        method,
        new URL(path, "https://gitdiagram.com"),
        new Headers({ [RUN_LOCAL_HEADER]: header }),
      );
    expect(at("/api/browse-index?page=3")).toBe(true);
    expect(at("/browse")).toBe(true);
    expect(at("/fastapi/fastapi")).toBe(false);
    expect(at("/api/generate/stream", "POST")).toBe(false);
    expect(at("/browse", "GET", "0")).toBe(false);
    expect(
      asksToRunLocal(
        "GET",
        new URL("https://gitdiagram.com/browse"),
        new Headers(),
      ),
    ).toBe(false);
  });
});

describe("warming after a deploy", () => {
  it("runs for the first twelve minutes after the upload, then stops", () => {
    const uploaded = "2026-12-09T10:00:00.000Z";
    const at = (iso: string) => deployWarmMinute(uploaded, Date.parse(iso));
    expect(at("2026-12-09T09:59:59.000Z")).toBeNull();
    expect(at("2026-12-09T10:00:30.000Z")).toBe(0);
    expect(at("2026-12-09T10:11:59.000Z")).toBe(11);
    expect(at("2026-12-09T10:12:00.000Z")).toBeNull();
    expect(deployWarmMinute(undefined)).toBeNull();
    expect(deployWarmMinute("not a date")).toBeNull();
  });

  it("covers every warm browse-index page exactly once", () => {
    const pages = Array.from({ length: 12 }, (_, minute) =>
      deployWarmIndexPages(minute),
    ).flat();
    expect(pages).toHaveLength(144);
    expect(new Set(pages).size).toBe(144);
    expect(pages).toContain("/api/browse-index?page=50");
    expect(pages).toContain("/api/browse-index?sort=stars_desc&page=50");
    expect(pages).toContain("/api/browse-index?sort=recent_desc&page=44");
  });
});

describe("production warming", () => {
  const site = "https://gitdiagram.com";
  const until = "2027-09-01T00:00:00Z";
  const end = Date.parse(until);
  const minute = "* * * * *";
  const five = "*/5 * * * *";

  it("covers the same 144 pages at either cadence, without overlapping timers", () => {
    const all = Array.from({ length: 12 }, (_, i) =>
      deployWarmIndexPages(i),
    ).flat();
    const fast = Array.from(
      { length: 144 },
      (_, i) =>
        warmSchedule(minute, site, until, end - (144 - i) * 60_000).indexPaths,
    ).flat();
    const normal = Array.from(
      { length: 72 },
      (_, i) => warmSchedule(five, site, until, end + i * 300_000).indexPaths,
    ).flat();
    expect(fast).toEqual(all);
    expect(normal).toEqual(all);
    expect(warmSchedule(five, site, until, end - 1).indexPaths).toEqual([]);
    expect(warmSchedule(minute, site, until, end).indexPaths).toEqual([]);
    expect(
      warmSchedule("*/15 * * * *", site, until, end - 1).indexPaths,
    ).toEqual([]);
  });

  it("fails closed on previews, missing or invalid settings, and at the cutoff", () => {
    for (const origin of [
      undefined,
      "https://gitdiagram-staging.example.com",
    ]) {
      expect(warmSchedule(minute, origin, until, end - 1).accelerated).toBe(
        false,
      );
    }
    for (const deadline of [undefined, "invalid", until]) {
      expect(warmSchedule(minute, site, deadline, end).accelerated).toBe(false);
      expect(warmSchedule(five, site, deadline, end).indexPaths).toHaveLength(
        2,
      );
    }
  });

  it("accepts only repository paths from the public catalogs", () => {
    expect(warmRepositoryPath("Owner-1", ".GitHub")).toBe("/owner-1/.github");
    for (const bad of ["", ".", "..", "/", "a/b", "x?foo", undefined, null]) {
      expect(warmRepositoryPath(bad, "repo")).toBeNull();
      expect(warmRepositoryPath("owner", bad)).toBeNull();
    }
    expect(warmRepositoryPath("api", "internal")).toBeNull();
  });
});

describe("the page re-render queue", () => {
  const config = (file: string) =>
    JSON.parse(
      readFileSync(file, "utf8")
        .replace(/^\s*\/\/.*$/gm, "")
        .replace(/,(\s*[}\]])/g, "$1"),
    ) as {
      vars: Record<string, string>;
      durable_objects: { bindings: { name: string; script_name?: string }[] };
    };
  const queue = (file: string) =>
    config(file).durable_objects.bindings.find(
      ({ name }) => name === "NEXT_CACHE_DO_QUEUE",
    );

  // The object is picked by hashing the page over this number: Workers that
  // disagree would queue one page in two objects and render it twice.
  it("is the same two objects for every Worker that queues a page", () => {
    for (const file of [
      "wrangler.jsonc",
      "wrangler.server.jsonc",
      "wrangler.server-local.jsonc",
    ]) {
      expect(queue(file), file).toBeDefined();
      expect(config(file).vars.MAX_REVALIDATE_CONCURRENCY, file).toBe("2");
    }
    // The edge Worker hands a page past its lifetime to the site's Worker.
    expect(queue("wrangler.edge.jsonc")).toBeUndefined();
  });

  it("keeps 50 slots, set in the Worker the objects live in", () => {
    const { vars } = config("wrangler.jsonc");
    expect(queue("wrangler.jsonc")?.script_name).toBeUndefined();
    expect(
      Number(vars.MAX_REVALIDATE_CONCURRENCY) *
        Number(vars.NEXT_CACHE_DO_QUEUE_MAX_REVALIDATION),
    ).toBe(50);
  });
});

describe("the limit on a repository's Markdown", () => {
  const paths = ["/a/b.md", "/a/b/llms.txt", "/a/b/llms.txt/acme-2027-01"];

  it.each(paths)("holds an unverified caller of %s", (path) => {
    expect(edgeDecision(path)).toEqual({
      action: "limit",
      limit: "LIMIT_REPO_PAGE",
    });
  });

  it.each(paths)("never holds a verified crawler back from %s", (path) => {
    expect(edgeDecision(path, true)).toBeNull();
  });

  it("leaves the site's own Markdown and other paths alone", () => {
    for (const path of [
      "/llms.txt",
      "/llms-full.txt",
      "/compare/mermaid/llms.txt",
      "/guides/legacy-codebase/llms.txt",
      "/a/b/llms.txt/c/d",
      "/a/b/diagram.png",
      "/a/b/video",
    ])
      expect(edgeDecision(path)).toBeNull();
  });
});
