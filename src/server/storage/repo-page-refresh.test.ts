import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { revalidatePath, revalidateTag } = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath, revalidateTag }));

import { proxyDecision } from "~/lib/proxy-rules";
import {
  scheduledSponsorCampaigns,
  type SponsorCampaign,
} from "~/lib/sponsor-campaign";
import {
  refreshVideoPages,
  refreshVideoPagesHere,
} from "~/server/explainer/cache";
import {
  refreshDiagramPagesHere,
  refreshLayoutPages,
} from "./repo-page-refresh";

describe("refreshLayoutPages", () => {
  const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));

  beforeEach(() => {
    revalidatePath.mockClear();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("CRON_SECRET", "s3cret");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("drops the page and card cached before the layout, as stored and as spelled", async () => {
    vi.stubEnv("REVALIDATE_ORIGIN", "");
    await refreshLayoutPages("Vercel", "Next.js");
    expect(revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/vercel/next.js",
      "/vercel/next.js/opengraph-image",
      "/Vercel/Next.js",
      "/Vercel/Next.js/opengraph-image",
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tells the site from a render container", async () => {
    vi.stubEnv("REVALIDATE_ORIGIN", "https://gitdiagram.com");
    await refreshLayoutPages("acme", "demo");
    expect(revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/acme/demo",
      "/acme/demo/opengraph-image",
    ]);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ];
    expect(String(url)).toBe("https://gitdiagram.com/api/internal/revalidate");
    expect(JSON.parse(String(init.body))).toEqual({
      card: { username: "acme", repo: "demo" },
    });
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer s3cret",
    );
  });

  it("logs a failed forward and carries on", async () => {
    vi.stubEnv("REVALIDATE_ORIGIN", "https://gitdiagram.com");
    fetchMock.mockResolvedValueOnce(new Response("no", { status: 500 }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(refreshLayoutPages("acme", "demo")).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("og.card_refresh_forward_failed"),
    );
  });
});

describe("refreshDiagramPagesHere", () => {
  const refreshed = () => {
    revalidatePath.mockClear();
    revalidateTag.mockClear();
    refreshDiagramPagesHere("Vercel", "Next.js");
    return revalidatePath.mock.calls.map(([path]) => path as string);
  };

  it("refreshes every cached answer that shows the diagram, by its own path", () => {
    const paths = refreshed();
    expect(paths).toEqual(
      expect.arrayContaining([
        "/vercel/next.js",
        "/Vercel/Next.js",
        "/vercel/next.js/opengraph-image",
        "/vercel/next.js.md",
        "/vercel/next.js/llms.txt",
        "/vercel/next.js/llms.txt/sentry-2026-12",
        "/vercel/next.js/video",
        "/vercel/next.js/diagram.png",
      ]),
    );
    // A route pattern would refresh nothing, or every repository.
    expect(paths.filter((path) => /[[\]]/.test(path))).toEqual([]);
    // The README picture's cached read keeps its tag.
    expect(revalidateTag).toHaveBeenCalledWith(
      "public-diagram-state:vercel:next.js",
      { expire: 0 },
    );
  });

  it("covers wherever the proxy sends a Markdown request, on any campaign's days", () => {
    const paths = refreshed();
    const campaigns: readonly SponsorCampaign[] = scheduledSponsorCampaigns;
    const days = campaigns.flatMap(({ startsAt, endsAt }) => [
      Date.parse(startsAt) - 1,
      Date.parse(startsAt),
      Date.parse(endsAt),
    ]);
    const served = days.map((now) => {
      const { decision } = proxyDecision(
        "GET",
        "/vercel/next.js.md",
        new Headers(),
        now,
      );
      return decision.action === "rewrite" ? decision.pathname : null;
    });
    expect(new Set(served).size).toBeGreaterThan(1);
    for (const path of served) expect(paths).toContain(path);
  });
});

describe("refreshVideoPagesHere", () => {
  it("refreshes every address of the Markdown, which links the video", () => {
    revalidatePath.mockClear();
    refreshVideoPagesHere("Vercel", "Next.js");
    const paths = revalidatePath.mock.calls.map(([path]) => path as string);
    expect(paths).toEqual(
      expect.arrayContaining([
        "/vercel/next.js/video",
        "/vercel/next.js.md",
        "/vercel/next.js/llms.txt",
        "/vercel/next.js/llms.txt/sentry-2026-12",
      ]),
    );
    // A route pattern would refresh nothing, or every repository.
    expect(paths.filter((path) => /[[\]]/.test(path))).toEqual([]);
  });
});

describe("refreshVideoPages from a render container", () => {
  beforeEach(() => vi.stubEnv("REVALIDATE_ORIGIN", "https://gitdiagram.com"));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is done only once the site has answered", async () => {
    let answer = (_response: Response) => {};
    const fetchMock = vi.fn(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    vi.stubGlobal("fetch", fetchMock);
    let done = false;
    const refreshed = Promise.resolve(refreshVideoPages("acme", "demo")).then(
      () => (done = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(done).toBe(false);
    answer(new Response("{}"));
    await refreshed;
  });

  it("logs a site that cannot be reached and carries on", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no route")));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(refreshVideoPages("acme", "demo")).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("video.cache_refresh_forward_failed"),
    );
  });
});
