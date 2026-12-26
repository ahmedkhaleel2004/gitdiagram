// @vitest-environment node
import { REVIEWED_SINCE } from "~/features/seo/reviewed-diagrams";
import { GOOGLE_RULE_SINCE } from "~/features/seo/google-index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Sitemaps from "~/lib/sitemaps";

const store = vi.hoisted(() => ({
  browse: [] as Array<{
    username: string;
    repo: string;
    lastSuccessfulAt: string;
  }>,
  videos: [] as Array<{ owner: string; repo: string; createdAt?: string }>,
  videosOn: true,
  wholeIndexReads: 0,
  /** The reads that fail as they do when storage is down. */
  down: [] as Array<"total" | "index" | "videos" | "hubs">,
  hubs: null as null | {
    updatedAt: string;
    hubs: Array<{ slug: string; pages: number }>;
  },
}));

const failWhenDown = (read: (typeof store.down)[number]) => {
  if (store.down.includes(read)) throw new Error("storage down");
};

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  unstable_cache: (read: () => Promise<unknown>) => read,
}));
vi.mock("~/server/browse-index-cache", () => ({
  getCachedBrowseIndex: async () => {
    failWhenDown("index");
    store.wholeIndexReads += 1;
    return store.browse;
  },
  getCachedBrowseIndexTotal: async () => {
    failWhenDown("total");
    return store.browse.length;
  },
}));
vi.mock("~/server/storage/architecture-hubs-read", () => ({
  readArchitectureHubs: async () => {
    failWhenDown("hubs");
    return store.hubs;
  },
}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: () => store.videosOn,
}));
vi.mock("~/server/explainer/catalog", () => ({
  listVideoCards: async () => {
    failWhenDown("videos");
    return store.videos;
  },
}));
vi.mock("~/lib/sitemaps", async (importOriginal) => ({
  ...(await importOriginal<typeof Sitemaps>()),
  // Small pages make the shard arithmetic visible.
  SITEMAP_PAGE_SIZE: 30,
  getSitemapCount: (routeCount: number, fixedRouteCount: number) =>
    Math.max(1, Math.ceil((routeCount + fixedRouteCount) / 30)),
}));

import robots from "./robots";
import sitemap, { generateSitemaps } from "./sitemap";
import { GET as sitemapIndex } from "./sitemap_index.xml/route";

const entry = (index: number) => ({
  username: "acme",
  repo: `repo-${index}`,
  lastSuccessfulAt: "2026-09-01T00:00:00.000Z",
});

beforeEach(() => {
  store.browse = [];
  store.videos = [];
  store.videosOn = true;
  store.wholeIndexReads = 0;
  store.hubs = null;
  store.down = [];
});

describe("robots.txt", () => {
  it("lets link-preview crawlers fetch video posters under /api", async () => {
    const [everyone] = (await robots()).rules as Array<{
      allow: string[];
      disallow: string[];
    }>;
    expect(everyone!.disallow).toContain("/api/");
    expect(everyone!.allow).toContain("/api/video/file");
  });

  it("lets crawlers load what a watch page needs, not the analytics proxy", async () => {
    for (const rule of (
      (await robots()).rules as Array<{
        allow: string | string[];
        disallow: string[];
      }>
    ).slice(0, 3)) {
      // A rendered watch page asks /api/video?username=…&repo=… for the video.
      expect(rule.allow).toEqual(
        expect.arrayContaining(["/api/video?", "/api/video/audio"]),
      );
      expect(rule.disallow).toEqual(
        expect.arrayContaining(["/phx9a/", "/api/video/file?*format=still"]),
      );
    }
  });

  it("names the AI search and assistant crawlers with the same rules", async () => {
    const rules = (await robots()).rules as Array<{
      userAgent: string | string[];
      allow: string | string[];
      disallow: string[];
    }>;
    const [everyone, , ai] = rules;
    expect(ai!.userAgent).toContain("GPTBot");
    // Pages, /llms.txt and /{owner}/{repo}.md are all under "/".
    expect(ai!.allow).toEqual(everyone!.allow);
    expect(ai!.disallow).toEqual(everyone!.disallow);
  });

  it("lets search engines fetch sponsor links so they see noindex", async () => {
    const [everyone, search] = (await robots()).rules as Array<{
      userAgent: string[];
      allow: string[];
      disallow: string[];
    }>;
    expect(search!.userAgent).toEqual(["Googlebot", "bingbot"]);
    expect(search!.allow).toEqual(everyone!.allow);
    expect(search!.disallow).toEqual([
      "/api/",
      "/phx9a/",
      "/api/video/file?*format=still",
    ]);
    expect(everyone!.disallow).toContain("/out/");
  });

  it("lists every sitemap shard, video pages included", async () => {
    store.browse = Array.from({ length: 5 }, (_, index) => entry(index));
    store.videos = Array.from({ length: 5 }, (_, index) => ({
      owner: "acme",
      repo: `video-${index}`,
    }));
    const shards = await generateSitemaps();
    expect(shards).toHaveLength(2);
    expect((await robots()).sitemap).toEqual([
      "https://gitdiagram.com/sitemap_index.xml",
      "https://gitdiagram.com/sitemap-0.xml",
      "https://gitdiagram.com/sitemap-1.xml",
    ]);
  });

  it("does not list an empty shard when videos are off", async () => {
    // Twenty-three fixed pages and seven repositories fill exactly one page of thirty.
    store.videosOn = false;
    store.browse = Array.from({ length: 7 }, (_, index) => entry(index));
    expect(await generateSitemaps()).toHaveLength(1);
    store.videosOn = true;
    expect(await generateSitemaps()).toHaveLength(2);
  });
});

describe("sitemap index", () => {
  it("lists every shard robots.txt lists, without the whole index", async () => {
    store.browse = Array.from({ length: 45 }, (_, index) => entry(index));
    const response = await sitemapIndex();
    expect(response.headers.get("content-type")).toContain("application/xml");
    const body = await response.text();
    expect(body).toContain("<sitemapindex");
    const locs = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(((await robots()).sitemap as string[]).slice(1));
    expect(locs).toHaveLength(3);
    // Both render on the placed server, which the whole index can kill.
    expect(store.wholeIndexReads).toBe(0);
  });
});

describe("sitemap", () => {
  it("lists the video gallery with the fixed pages while videos are on", async () => {
    const urls = (await sitemap({ id: Promise.resolve("0") })).map(
      (route) => route.url,
    );
    expect(urls).toContain("https://gitdiagram.com/videos");
    expect(urls).toContain("https://gitdiagram.com/visualize-codebase");

    store.videosOn = false;
    const without = (await sitemap({ id: Promise.resolve("0") })).map(
      (route) => route.url,
    );
    expect(without).not.toContain("https://gitdiagram.com/videos");
  });

  it("lists the architecture hubs and each of their pages", async () => {
    store.hubs = {
      updatedAt: "2026-11-09T07:45:00.000Z",
      hubs: [
        { slug: "python", pages: 2 },
        { slug: "ai-agents", pages: 1 },
      ],
    };
    const urls = (await sitemap({ id: Promise.resolve("0") })).map(
      (route) => route.url,
    );
    expect(urls).toEqual(
      expect.arrayContaining([
        "https://gitdiagram.com/architecture-examples",
        "https://gitdiagram.com/architecture-examples/python",
        "https://gitdiagram.com/architecture-examples/python/2",
        "https://gitdiagram.com/architecture-examples/ai-agents",
      ]),
    );
    expect(urls).not.toContain(
      "https://gitdiagram.com/architecture-examples/python/1",
    );
  });
});

describe("sitemap order", () => {
  it("moves a reviewed diagram forward exactly once, leaving its forks and old names alone", async () => {
    const reviewed = {
      ...entry(1),
      username: "FlightCtl",
      repo: "FlightCtl",
      stargazerCount: 166,
    };
    const oldName = {
      ...entry(2),
      username: "posit-dev",
      repo: "ark",
      stargazerCount: 337,
      renamed: true,
    };
    store.browse = [{ ...reviewed, username: "fork" }, oldName, reviewed];
    const pages = (
      await Promise.all(
        [0, 1, 2].map((id) => sitemap({ id: Promise.resolve(String(id)) })),
      )
    ).flat();
    const repos = pages.filter(
      (p) => p.url.endsWith("/flightctl") || p.url.endsWith("/ark"),
    );
    expect(repos.map((p) => [p.url, p.priority])).toEqual([
      ["https://gitdiagram.com/flightctl/flightctl", 0.7],
      ["https://gitdiagram.com/fork/flightctl", 0.5],
      ["https://gitdiagram.com/posit-dev/ark", 0.5],
    ]);
    expect(repos[0]?.lastModified).toEqual(REVIEWED_SINCE);
    expect(repos[1]?.lastModified).toEqual(GOOGLE_RULE_SINCE);
  });

  it("opens the first page with the repositories Google may show, each once", async () => {
    store.videos = [{ owner: "acme", repo: "video-0" }];
    const stars: Record<number, number> = {
      3: 50_000,
      9: 60_000,
      12: 499,
      25: 90_000,
    };
    store.browse = Array.from({ length: 30 }, (_, index) => ({
      ...entry(index),
      stargazerCount: stars[index] ?? 10,
      // Well known, but drawn before diagrams had a structure.
      ...(index === 9 ? { lastSuccessfulAt: "2025-04-01T00:00:00.000Z" } : {}),
    }));
    const pages = [
      ...(await sitemap({ id: Promise.resolve("0") })),
      ...(await sitemap({ id: Promise.resolve("1") })),
      ...(await sitemap({ id: Promise.resolve("2") })),
    ];
    const urls = pages.map((route) => route.url);
    const repoUrls = urls.filter((url) => url.includes("/acme/repo-"));
    expect(new Set(repoUrls).size).toBe(30);
    expect(repoUrls.slice(0, 3)).toEqual([
      "https://gitdiagram.com/acme/repo-25",
      "https://gitdiagram.com/acme/repo-3",
      "https://gitdiagram.com/acme/repo-0",
    ]);
    expect(urls).toHaveLength(new Set(urls).size);
    // Made before the rule: dated by it, so Google fetches the page again.
    const old = pages.find((page) => page.url.endsWith("/acme/repo-9"));
    expect(old?.lastModified).toEqual(GOOGLE_RULE_SINCE);
  });

  it("leaves out repositories whose owners opted out of search", async () => {
    store.videos = [{ owner: "RomHackMan", repo: "minimsys" }];
    const optedOut = {
      username: "romhackman",
      repo: "minimsys",
      lastSuccessfulAt: "2026-11-01T00:00:00.000Z",
      stargazerCount: 90_000,
    };
    store.browse = [
      optedOut,
      ...Array.from({ length: 41 }, (_, index) => ({
        ...entry(index),
        stargazerCount: 5,
      })),
    ];
    const pages = [
      ...(await sitemap({ id: Promise.resolve("0") })),
      ...(await sitemap({ id: Promise.resolve("1") })),
      ...(await sitemap({ id: Promise.resolve("2") })),
    ];
    const urls = pages.map((route) => route.url);
    expect(urls.filter((url) => url.includes("minimsys"))).toEqual([]);
    expect(urls.filter((url) => url.includes("/acme/repo-"))).toHaveLength(41);
  });
});

describe("when storage cannot be read", () => {
  const first = () => sitemap({ id: Promise.resolve("0") });

  beforeEach(() => {
    store.browse = Array.from({ length: 45 }, (_, index) => entry(index));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  // Next.js keeps the last good copy of a page whose refresh throws.
  it.each(["index", "videos", "hubs"] as const)(
    "fails the sitemap instead of leaving pages out (%s), and logs why",
    async (read) => {
      store.down = [read];
      await expect(first()).rejects.toThrow("storage down");
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("sitemap.read_failed"),
      );
    },
  );

  it.each(["total", "videos", "hubs"] as const)(
    "fails the sitemap index instead of listing fewer shards (%s)",
    async (read) => {
      store.down = [read];
      await expect(sitemapIndex()).rejects.toThrow("storage down");
    },
  );

  it("still answers robots.txt, naming the sitemap index", async () => {
    store.down = ["total"];
    const { rules, sitemap: listed } = await robots();
    expect(rules).toHaveLength(3);
    expect(listed).toEqual(["https://gitdiagram.com/sitemap_index.xml"]);
  });

  it("lets a build, which may have no storage, go on with the fixed pages", async () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    store.down = ["total", "index", "videos", "hubs"];
    expect(await generateSitemaps()).toHaveLength(1);
    expect((await first()).map((route) => route.url)).toContain(
      "https://gitdiagram.com/browse",
    );
  });
});
