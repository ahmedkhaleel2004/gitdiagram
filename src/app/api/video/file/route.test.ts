import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasVideoArtifact: vi.fn(),
  readVideoArtifact: vi.fn(),
  hasRender: vi.fn(),
  readPicture: vi.fn(),
  readRender: vi.fn(),
  renderDownloadUrl: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: () => true,
}));
vi.mock("~/server/explainer/cache", () => ({
  videoResponseTag: (username: string, repo: string) =>
    `video/${username}/${repo}`,
}));
vi.mock("~/server/explainer/store", () => ({
  hasRender: mocks.hasRender,
  hasVideoArtifact: mocks.hasVideoArtifact,
  readPicture: mocks.readPicture,
  readRender: mocks.readRender,
  readVideoArtifact: mocks.readVideoArtifact,
  renderDownloadUrl: mocks.renderDownloadUrl,
}));

import { GET } from "./route";

const v = "2026-09-24T08:06:45.297Z";
const get = (query: Record<string, string>) =>
  GET(
    new Request(
      `https://gitdiagram.com/api/video/file?${new URLSearchParams({
        username: "acme",
        repo: "widget",
        v,
        ...query,
      }).toString()}`,
    ),
  );

beforeEach(() => {
  mocks.hasVideoArtifact.mockResolvedValue(true);
  mocks.readVideoArtifact.mockResolvedValue({
    createdAt: v,
    meta: { owner: "acme", repo: "widget" },
  });
});
afterEach(() => vi.clearAllMocks());

describe("GET /api/video/file", () => {
  it("redirects an MP4 download only when the file exists", async () => {
    mocks.renderDownloadUrl.mockResolvedValue("https://r2.example/signed");
    mocks.hasRender.mockResolvedValue(true);
    const found = await get({ format: "landscape" });
    expect(found.status).toBe(302);
    expect(found.headers.get("location")).toBe("https://r2.example/signed");

    mocks.hasRender.mockResolvedValue(false);
    const missing = await get({ format: "landscape" });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
  });

  it("caches a poster forever only when its URL names when it was made", async () => {
    mocks.readRender.mockResolvedValue({
      body: Buffer.from("jpg"),
      current: true,
    });
    const stamped = await get({ format: "poster", p: "1790237205297" });
    expect(stamped.headers.get("cache-control")).toContain("immutable");
    // Versioned stills and posters check existence via HEAD instead of reading the full artifact JSON.
    expect(mocks.hasVideoArtifact).toHaveBeenCalledWith("acme", "widget");
    expect(mocks.readVideoArtifact).not.toHaveBeenCalled();
    const bare = await get({ format: "still" });
    expect(bare.status).toBe(200);
    expect(bare.headers.get("cache-control")).not.toContain("immutable");
    expect(mocks.readVideoArtifact).not.toHaveBeenCalled();
  });

  it("returns 404 for a leftover versioned still or poster when the video record is gone", async () => {
    mocks.hasVideoArtifact.mockResolvedValue(false);
    mocks.readRender.mockResolvedValue({
      body: Buffer.from("leftover-jpg"),
      current: true,
    });
    const still = await get({ format: "still", p: "1790237205297" });
    expect(still.status).toBe(404);
    expect(still.headers.get("cache-control")).toBe("no-store");
    await expect(still.json()).resolves.toEqual({
      ok: false,
      error: "This video does not exist.",
    });

    const poster = await get({ format: "poster", p: "1790237205297" });
    expect(poster.status).toBe(404);
    expect(poster.headers.get("cache-control")).toBe("no-store");
  });

  it("never caches an older engine's poster forever, since the current one replaces it", async () => {
    mocks.readRender.mockResolvedValue({
      body: Buffer.from("jpg"),
      current: false,
    });
    const fallback = await get({
      format: "still",
      p: "1790237205297",
      e: "24",
    });
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("cache-control")).not.toContain("immutable");
    // Minutes, not a day: the URL names the current engine, whose picture
    // replaces this one as soon as it is drawn.
    expect(fallback.headers.get("cache-control")).toBe(
      "public, max-age=60, s-maxage=300",
    );
  });

  it("serves the latest video's poster without a version, and nothing else", async () => {
    mocks.readRender.mockResolvedValue({
      body: Buffer.from("jpg"),
      current: true,
    });
    const latest = await get({ format: "poster", v: "" });
    expect(latest.status).toBe(400);
    const request = (format: string) =>
      GET(
        new Request(
          `https://gitdiagram.com/api/video/file?username=acme&repo=widget&format=${format}`,
        ),
      );
    const poster = await request("poster");
    expect(poster.status).toBe(200);
    expect(poster.headers.get("cache-control")).toBe(
      "public, max-age=3600, s-maxage=86400",
    );
    expect(poster.headers.get("vercel-cache-tag")).toBe("video/acme/widget");
    expect(mocks.readRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ createdAt: v }),
      "poster.jpg",
    );
    for (const format of ["still", "landscape", "vertical", "picture"])
      expect((await request(format)).status).toBe(400);
    // An older engine's picture is kept only minutes here too.
    mocks.readRender.mockResolvedValue({
      body: Buffer.from("jpg"),
      current: false,
    });
    expect((await request("poster")).headers.get("cache-control")).toBe(
      "public, max-age=60, s-maxage=300",
    );
  });

  it("serves a film's README picture forever, and only picture ids", async () => {
    // A JPEG header: SOI, then SOF0 (height 600, width 800).
    const jpeg = Buffer.alloc(40);
    jpeg.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 2, 88, 3, 32]);
    mocks.readPicture.mockResolvedValue(jpeg);
    const found = await get({ format: "picture", id: "img2" });
    expect(found.status).toBe(200);
    expect(found.headers.get("content-type")).toBe("image/jpeg");
    expect(found.headers.get("cache-control")).toContain("immutable");
    expect(mocks.readPicture).toHaveBeenCalledWith("acme", "widget", v, "img2");
    expect((await get({ format: "picture", id: "../x" })).status).toBe(400);
    mocks.readPicture.mockResolvedValue(Buffer.from("<svg onload=alert(1)>"));
    expect((await get({ format: "picture", id: "img1" })).status).toBe(404);
    mocks.readPicture.mockResolvedValue(null);
    expect((await get({ format: "picture", id: "img1" })).status).toBe(404);
  });

  it("never caches an MP4 streamed from local storage", async () => {
    mocks.renderDownloadUrl.mockResolvedValue(null);
    mocks.readRender.mockResolvedValue({
      body: Buffer.from("mp4"),
      current: true,
    });
    const response = await get({ format: "vertical" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-disposition")).toContain(
      "acme-widget-explained-vertical.mp4",
    );
  });
});
