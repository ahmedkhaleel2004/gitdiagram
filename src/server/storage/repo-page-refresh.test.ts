import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath, revalidateTag: vi.fn() }));

import { refreshLayoutPages } from "./repo-page-refresh";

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
