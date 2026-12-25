import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as NextServer from "next/server";
import type * as Store from "~/server/diagram-layout/store";

const {
  callbacks,
  readStoredLayout,
  readPublicDiagramState,
  requestDiagramLayout,
  limiter,
  context,
} = vi.hoisted(() => ({
  callbacks: [] as Array<() => Promise<void>>,
  readStoredLayout: vi.fn(),
  readPublicDiagramState: vi.fn(),
  requestDiagramLayout: vi.fn(async () => "asked"),
  limiter: vi.fn(),
  context: { current: undefined as unknown },
}));
vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof NextServer>()),
  after: (callback: () => Promise<void>) => callbacks.push(callback),
}));
vi.mock("~/server/diagram-layout/store", async (importOriginal) => ({
  ...(await importOriginal<typeof Store>()),
  currentLayoutVersion: () => "v1",
  readStoredLayout,
}));
vi.mock("~/server/diagram-layout/request", () => ({ requestDiagramLayout }));
vi.mock("~/server/storage/public-diagram-state", () => ({
  readPublicDiagramState,
}));
vi.mock("~/server/cloudflare-context", () => ({
  cloudflareContext: () => context.current,
}));

import { GET } from "./route";
import { diagramChartHash } from "~/server/diagram-layout/store";

const diagram = 'flowchart TD\n  api["API"]';
const hash = diagramChartHash(diagram);
const layout = { viewBox: { x: 0, y: 0, w: 1, h: 1 }, nodes: [] };

const get = (query: string, owner = "acme", repo = "demo") =>
  GET(
    new Request(
      `https://gitdiagram.com/api/diagram-layout/${owner}/${repo}?${query}`,
      { headers: { "x-forwarded-for": "203.0.113.9" } },
    ),
    {
      params: Promise.resolve({ owner, repo }),
    },
  );

describe("GET /api/diagram-layout/{owner}/{repo}", () => {
  beforeEach(() => {
    callbacks.length = 0;
    vi.clearAllMocks();
    context.current = undefined;
    readPublicDiagramState.mockResolvedValue({
      state: { diagram },
      failed: false,
    });
  });

  it("answers the stored layout of that very diagram, shared for a day", async () => {
    readStoredLayout.mockResolvedValue({
      version: "v1",
      chartHash: hash,
      layout,
      // The page's server's own: never sent.
      carvings: { version: "cv1", candidates: [] },
    });
    const response = await get(`v=v1&h=${hash}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    // A deleted diagram's layout must leave the shared caches within a day.
    expect(response.headers.get("cdn-cache-control")).toBe(
      "public, max-age=86400",
    );
    expect(await response.json()).toEqual({
      version: "v1",
      chartHash: hash,
      layout,
    });
    expect(callbacks).toHaveLength(0);
  });

  it("misses a layout of an older diagram, never kept, and asks for the new one", async () => {
    readStoredLayout.mockResolvedValue({
      version: "v1",
      chartHash: "0".repeat(32),
      layout,
    });
    const response = await get(`v=v1&h=${hash}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      reason: "laid out for an older diagram",
    });
    await Promise.all(callbacks.map((callback) => callback()));
    expect(requestDiagramLayout).toHaveBeenCalledWith(
      "acme",
      "demo",
      hash,
      "laid out for an older diagram",
    );
  });

  it("never asks for a diagram the public store does not hold", async () => {
    readStoredLayout.mockResolvedValue(null);
    const response = await get(`v=v1&h=${"f".repeat(32)}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      reason: "not the public diagram",
    });
    await Promise.all(callbacks.map((callback) => callback()));
    expect(requestDiagramLayout).not.toHaveBeenCalled();
  });

  it("stops serving a deleted diagram's layout, even one still stored", async () => {
    readStoredLayout.mockResolvedValue({
      version: "v1",
      chartHash: hash,
      layout,
    });
    readPublicDiagramState.mockResolvedValue({ state: null, failed: false });
    const response = await get(`v=v1&h=${hash}`);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(callbacks).toHaveLength(0);
  });

  it("says so when the public diagram cannot be read", async () => {
    readStoredLayout.mockResolvedValue({
      version: "v1",
      chartHash: hash,
      layout,
    });
    readPublicDiagramState.mockResolvedValue({ state: null, failed: true });
    expect((await get(`v=v1&h=${hash}`)).status).toBe(503);
  });

  it("holds each address to its limit of misses, and then never asks", async () => {
    readStoredLayout.mockResolvedValue(null);
    limiter.mockResolvedValueOnce({ success: true });
    limiter.mockResolvedValueOnce({ success: false });
    context.current = {
      env: { LIMIT_DIAGRAM_LAYOUT_MISS: { limit: limiter } },
    };
    expect((await get(`v=v1&h=${hash}`)).status).toBe(404);
    const limited = await get(`v=v1&h=${hash}`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(limiter).toHaveBeenCalledWith({ key: "203.0.113.9" });
    // Only the first miss asks for the layout.
    expect(callbacks).toHaveLength(1);
  });

  it("never counts a hit against the address", async () => {
    readStoredLayout.mockResolvedValue({
      version: "v1",
      chartHash: hash,
      layout,
    });
    context.current = {
      env: { LIMIT_DIAGRAM_LAYOUT_MISS: { limit: limiter } },
    };
    expect((await get(`v=v1&h=${hash}`)).status).toBe(200);
    expect(limiter).not.toHaveBeenCalled();
  });

  it("refuses another release's version and a bad address", async () => {
    expect((await get(`v=v0&h=${hash}`)).status).toBe(404);
    expect((await get("v=v1&h=nothex")).status).toBe(400);
    expect((await get(`v=v1&h=${hash}`, "-bad-")).status).toBe(400);
    expect(readStoredLayout).not.toHaveBeenCalled();
  });

  it("says so when storage fails", async () => {
    readStoredLayout.mockRejectedValue(new Error("R2 down"));
    const response = await get(`v=v1&h=${hash}`);
    expect(response.status).toBe(503);
    expect(callbacks).toHaveLength(0);
  });
});
