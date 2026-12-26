import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(() => true),
  readVoiceClip: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: mocks.enabled,
}));
vi.mock("~/server/explainer/store", () => ({
  readVoiceClip: mocks.readVoiceClip,
}));

import { GET } from "./route";

const v = "2026-09-24T08:06:45.297Z";
const get = (query: Record<string, string> = {}, range?: string) =>
  GET(
    new Request(
      `https://gitdiagram.com/api/video/audio?${new URLSearchParams({
        username: "acme",
        repo: "widget",
        beat: "0",
        v,
        ...query,
      }).toString()}`,
      range ? { headers: { range } } : undefined,
    ),
  );

afterEach(() => {
  vi.clearAllMocks();
  mocks.enabled.mockReturnValue(true);
});

describe("GET /api/video/audio", () => {
  it("serves a take as MP3 that can be cached forever", async () => {
    mocks.readVoiceClip.mockResolvedValue(Buffer.from("mp3 bytes"));
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, s-maxage=31536000, immutable",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe(
      "mp3 bytes",
    );
    expect(mocks.readVoiceClip).toHaveBeenCalledWith("acme", "widget", v, 0);
  });

  it("still serves an older video's later clips", async () => {
    mocks.readVoiceClip.mockResolvedValue(Buffer.from("mp3"));
    expect((await get({ beat: "5" })).status).toBe(200);
    expect(mocks.readVoiceClip).toHaveBeenCalledWith("acme", "widget", v, 5);
  });

  it("sends the rest of a take to a download that broke", async () => {
    mocks.readVoiceClip.mockResolvedValue(Buffer.from("mp3 bytes"));
    const rest = await get({}, "bytes=4-");
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-range")).toBe("bytes 4-8/9");
    expect(await rest.text()).toBe("bytes");
    const none = await get({}, "bytes=9-");
    expect(none.status).toBe(416);
    expect(none.headers.get("content-range")).toBe("bytes */9");
  });

  it.each(["bytes=0-3", "bytes=-4", "bytes=1-2,4-5", "lines=1-"])(
    "sends all of it for a range it does not serve (%s)",
    async (range) => {
      mocks.readVoiceClip.mockResolvedValue(Buffer.from("mp3 bytes"));
      const response = await get({}, range);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("mp3 bytes");
    },
  );

  it("answers 404 for a clip that is not stored", async () => {
    mocks.readVoiceClip.mockResolvedValue(null);
    const response = await get();
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).not.toContain("immutable");
  });

  it("answers 404 while explainer videos are off", async () => {
    mocks.enabled.mockReturnValue(false);
    expect((await get()).status).toBe(404);
    expect(mocks.readVoiceClip).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([
    { beat: "-1" },
    { beat: "32" },
    { beat: "1.5" },
    { beat: "one" },
    { v: "yesterday" },
    { username: "-bad-" },
    { repo: "../etc" },
  ])("rejects a bad request %o", async (query) => {
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(mocks.readVoiceClip).not.toHaveBeenCalled();
  });
});
