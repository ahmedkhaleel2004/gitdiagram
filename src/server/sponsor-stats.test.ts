import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { caches, cache, headers } = vi.hoisted(() => {
  const caches = new Map<
    string,
    { callback: () => Promise<unknown>; options: { revalidate: number } }
  >();
  return {
    caches,
    cache: (
      callback: () => Promise<unknown>,
      keys: string[],
      options: { revalidate: number },
    ) => {
      caches.set(keys.join(), { callback, options });
      return callback;
    },
    headers: vi.fn(async () => ({ Accept: "application/vnd.github+json" })),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: cache }));
vi.mock("~/server/github-auth", () => ({ getGitHubApiHeaders: headers }));

import {
  GITHUB_SECTIONS,
  NOT_PAGE_SEGMENTS,
  OWN_PAGE_SECTIONS,
} from "~/lib/site-sections";
import { getSponsorStats } from "~/server/sponsor-stats";

const trackedSince = Date.parse("2024-12-26T12:39:22Z") / 1000;
const recentRow = [82000, 32000, 28000, 58000, 12000, 8500];
const lifetimeRow = [900000, 380000, trackedSince];
/** Browse's, then all. */
const repeatsRow = [3000, 5000];
const request = vi.fn<typeof fetch>();
/** PostHog's row for a query, by its name. */
const rowFor = (
  name: string,
  { recent = recentRow, lifetime = lifetimeRow, repeats = repeatsRow } = {},
) =>
  name.endsWith("-repeats")
    ? repeats
    : name === "sponsor-stats-lifetime"
      ? lifetime
      : recent;
type QueryBody = { query: { query: string }; refresh: string; name: string };
const queryBody = (name: string) =>
  request.mock.calls
    .map(([, init]) => init?.body)
    .filter((body): body is string => typeof body === "string")
    .map((body) => JSON.parse(body) as QueryBody)
    .find((body) => body.name === name)!;

function sources({
  stars = 16200 as unknown,
  ...rows
}: Parameters<typeof rowFor>[1] & { stars?: unknown } = {}) {
  request.mockImplementation(async (url, init) => {
    if (!String(url).includes("posthog.com"))
      return Response.json({ stargazers_count: stars });
    const { name } = JSON.parse(init!.body as string) as QueryBody;
    return Response.json({ results: [rowFor(name, rows)] });
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", request);
  vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "test-query-key");
  vi.stubEnv("POSTHOG_PROJECT_ID", "113380");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-17T23:41:00Z"));
  request.mockReset();
  sources();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sponsor stats", () => {
  it("refreshes 30-day figures hourly and lifetime totals daily on rounded UTC cutoffs", async () => {
    const result = await getSponsorStats();
    expect(result).toEqual({
      asOf: "2026-09-17T23:00:00.000Z",
      trackedSince: "2024-12-26T12:39:22.000Z",
      monthlyVisitors: 32000,
      // Less the views sent more than once for one page.
      monthlyPageviews: 77000,
      lifetimeVisitors: 380000,
      lifetimePageviews: 895000,
      repoVisitors: 28000,
      repoPageviews: 58000,
      homePageviews: 12000,
      browsePageviews: 5500,
      githubStars: 16200,
    });
    expect([...caches].map(([key, { options }]) => [key, options])).toEqual([
      ["sponsor-stats-recent-v5", { revalidate: 3600 }],
      ["sponsor-stats-lifetime-v5", { revalidate: 86400 }],
      ["sponsor-stats-stars-v1", { revalidate: 3600 }],
    ]);
    const recent = queryBody("sponsor-stats-30-days");
    // 2026-09-17T23:00:00Z: the scan is bounded to the 30-day window.
    expect(recent.query.query).toContain(
      "timestamp >= toDateTime(1789686000, 'UTC') - INTERVAL 30 DAY",
    );
    expect(recent.query.query).toContain(
      "timestamp < toDateTime(1789686000, 'UTC')",
    );
    expect(recent.query.query).toContain(
      "properties.$host IN ('gitdiagram.com', 'www.gitdiagram.com')",
    );
    // The repeats are counted over the same window.
    expect(queryBody("sponsor-stats-30-days-repeats").query.query).toContain(
      "timestamp >= toDateTime(1789686000, 'UTC') - INTERVAL 30 DAY",
    );
    expect(queryBody("sponsor-stats-lifetime-repeats").query.query).toContain(
      "timestamp < toDateTime(1789603200, 'UTC')",
    );
    const lifetime = queryBody("sponsor-stats-lifetime");
    // 2026-09-17T00:00:00Z.
    expect(lifetime.query.query).toContain(
      "timestamp < toDateTime(1789603200, 'UTC')",
    );
    // No forced recomputation: PostHog may reuse its result for the same query.
    expect([recent.refresh, lifetime.refresh]).toEqual(["async", "async"]);
    expect(JSON.stringify(result)).not.toContain("test-query-key");
  });

  it("counts guide, comparison and example pages with the repositories, not addresses with nothing behind them", async () => {
    await getSponsorStats();
    const { query } = queryBody("sponsor-stats-30-days").query;
    for (const section of OWN_PAGE_SECTIONS)
      expect(query).not.toContain(`'${section}'`);
    // In both the visitors' and the page views' condition.
    for (const section of [...NOT_PAGE_SEGMENTS, ...GITHUB_SECTIONS])
      expect(query.split(`'${section}'`)).toHaveLength(3);
  });

  it("leaves the bots PostHog names out of every figure, and nobody else", async () => {
    await getSponsorStats();
    for (const name of [
      "sponsor-stats-30-days",
      "sponsor-stats-30-days-repeats",
      "sponsor-stats-lifetime",
      "sponsor-stats-lifetime-repeats",
    ]) {
      const { query } = queryBody(name).query;
      expect(query).toContain(
        "AND NOT (properties.$virt_traffic_type IN ('Bot', 'AI Agent')",
      );
      expect(query).toContain("properties.$virt_bot_name != 'Claude Desktop'");
      // A guess from an odd user agent, which catches people.
      expect(query).not.toContain("Automation");
    }
  });

  it("returns no figures, and asks PostHog nothing, without credentials", async () => {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
    expect(await getSponsorStats()).toBeNull();
    expect(
      request.mock.calls.filter(([url]) => String(url).includes("posthog")),
    ).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(
      "Sponsor stats unavailable.",
      expect.stringContaining("credentials are not configured"),
    );
  });

  it("does not cache failed refreshes as successes", async () => {
    request.mockResolvedValue(new Response(null, { status: 503 }));
    for (const { callback } of caches.values()) {
      await expect(callback()).rejects.toThrow("refresh failed");
    }
    expect(await getSponsorStats()).toBeNull();
  });

  it("returns no figures when any source fails", async () => {
    // GitHub rate limited.
    request.mockImplementation(async (url, init) => {
      if (String(url).includes("github.com"))
        return new Response(null, { status: 403 });
      const { name } = JSON.parse(init!.body as string) as QueryBody;
      return Response.json({ results: [rowFor(name)] });
    });
    expect(await getSponsorStats()).toBeNull();
    // Only the lifetime scan fails.
    request.mockImplementation(async (url, init) => {
      if (String(url).includes("github.com"))
        return Response.json({ stargazers_count: 16200 });
      const { name } = JSON.parse(init!.body as string) as QueryBody;
      return name === "sponsor-stats-lifetime"
        ? new Response(null, { status: 504 })
        : Response.json({ results: [rowFor(name)] });
    });
    expect(await getSponsorStats()).toBeNull();
    expect(console.error).toHaveBeenLastCalledWith(
      "Sponsor stats unavailable.",
      "lifetime totals: Error: Sponsor analytics refresh failed (504).",
    );
  });

  it("rejects incomplete query responses instead of publishing zero metrics", async () => {
    sources({ recent: [82000, 32000] });
    expect(await getSponsorStats()).toBeNull();
    sources({ lifetime: [900000] });
    expect(await getSponsorStats()).toBeNull();
  });

  it("rejects inconsistent audience totals and invalid GitHub data", async () => {
    sources({ recent: [100, 32000, 28000, 58000, 12000, 8500] });
    expect(await getSponsorStats()).toBeNull();
    sources({ lifetime: [900000, 20000, trackedSince] });
    expect(await getSponsorStats()).toBeNull();
    sources({ lifetime: [900000, 380000, 0] });
    expect(await getSponsorStats()).toBeNull();
    // More repeats than browse page views.
    sources({ repeats: [8501, 9000] });
    expect(await getSponsorStats()).toBeNull();
    sources({ stars: "unknown" });
    expect(await getSponsorStats()).toBeNull();
  });

  it("waits for a query PostHog runs in the background", async () => {
    request.mockImplementation(async (url, init) => {
      if (String(url).includes("github.com"))
        return Response.json({ stargazers_count: 16200 });
      if (init?.method === "POST") {
        const { name } = JSON.parse(init.body as string) as QueryBody;
        return name === "sponsor-stats-lifetime"
          ? Response.json({ query_status: { id: "q1", complete: false } })
          : Response.json({ results: [rowFor(name)] });
      }
      expect(String(url)).toContain("/query/q1/");
      return Response.json({
        query_status: {
          id: "q1",
          complete: true,
          results: { results: [lifetimeRow] },
        },
      });
    });
    // No real wait between polls.
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) =>
      setImmediate(run)) as unknown as typeof setTimeout);
    const result = await getSponsorStats();
    expect(result?.lifetimeVisitors).toBe(380000);
    expect(result?.monthlyVisitors).toBe(32000);
  });

  it("does not send credentials to a malformed project URL", async () => {
    vi.stubEnv("POSTHOG_PROJECT_ID", "../other");
    expect(await getSponsorStats()).toBeNull();
    expect(
      request.mock.calls.filter(([url]) => String(url).includes("posthog")),
    ).toEqual([]);
  });
});
