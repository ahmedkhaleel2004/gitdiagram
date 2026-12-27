// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSiteData } from "./read-site-data";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("readSiteData", () => {
  const text = (response: Response) => response.text();

  it.each([502, 503, 504, "disconnect"])(
    "recovers once after %s",
    async (failure) => {
      vi.useFakeTimers();
      const get = vi.spyOn(globalThis, "fetch");
      if (typeof failure === "number")
        get.mockResolvedValueOnce(new Response(null, { status: failure }));
      else get.mockRejectedValueOnce(new TypeError("connection lost"));
      get.mockResolvedValueOnce(new Response("ready"));
      const read = readSiteData("/api/video", text);
      await vi.advanceTimersByTimeAsync(250);
      await expect(read).resolves.toBe("ready");
      expect(get).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([404, 429, 503])(
    "honors a refusal or requested wait (%s)",
    async (status) => {
      const get = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("stop", {
          status,
          headers: status === 503 ? { "Retry-After": "60" } : {},
        }),
      );
      await expect(readSiteData("/api/video", text)).resolves.toBe("stop");
      expect(get).toHaveBeenCalledOnce();
    },
  );

  it("does not retry a cancelled search", async () => {
    vi.useFakeTimers();
    const get = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new TypeError("offline"));
    const controller = new AbortController();
    const read = readSiteData("/api/browse-index", text, {
      signal: controller.signal,
    });
    const result = expect(read).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(250);
    await result;
    expect(get).toHaveBeenCalledOnce();
  });

  it("times out even if a response stalls after the headers", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (_, init) =>
        ({
          status: 200,
          text: () =>
            new Promise((_, reject) => {
              init!.signal!.addEventListener("abort", () =>
                reject(new DOMException("cancelled", "AbortError")),
              );
            }),
        }) as Response,
    );
    const result = expect(
      readSiteData("/api/video", text),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
  });
});
