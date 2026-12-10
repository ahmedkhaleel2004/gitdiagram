import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath, revalidateTag: vi.fn() }));

import { refreshShareCard } from "./repo-page-refresh";

describe("refreshShareCard", () => {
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

  it("drops only the card, as stored and as spelled", async () => {
    vi.stubEnv("REVALIDATE_ORIGIN", "");
    await refreshShareCard("Vercel", "Next.js");
    expect(revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/vercel/next.js/opengraph-image",
      "/Vercel/Next.js/opengraph-image",
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tells the site from a render container", async () => {
    vi.stubEnv("REVALIDATE_ORIGIN", "https://gitdiagram.com");
    await refreshShareCard("acme", "demo");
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
    await expect(refreshShareCard("acme", "demo")).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("og.card_refresh_forward_failed"),
    );
  });
});
