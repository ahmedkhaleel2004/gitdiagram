// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type * as NextServer from "next/server";
import type * as Store from "~/server/diagram-layout/store";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getPreview: vi.fn(),
  writePreview: vi.fn(),
  readStoredLayout: vi.fn(),
  requestDiagramLayout: vi.fn(async () => "asked"),
  layoutMissAllowed: vi.fn(async () => true),
  afterCallback: undefined as undefined | (() => Promise<void>),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/diagram-layout/store", async (importOriginal) => ({
  ...(await importOriginal<typeof Store>()),
  currentLayoutVersion: () => "v1",
  readStoredLayout: mocks.readStoredLayout,
}));
vi.mock("~/server/diagram-layout/request", () => ({
  requestDiagramLayout: mocks.requestDiagramLayout,
}));
vi.mock("~/server/diagram-layout/miss-limit", () => ({
  layoutMissAllowed: mocks.layoutMissAllowed,
}));

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof NextServer>("next/server");
  return {
    ...actual,
    after: mocks.after,
  };
});

vi.mock("~/server/storage/artifact-store", () => ({
  getPublicDiagramPreview: mocks.getPreview,
  writePublicDiagramPreview: mocks.writePreview,
}));

import { GET } from "~/app/api/diagram-preview/route";
import { diagramChartHash } from "~/server/diagram-layout/store";

describe("GET /api/diagram-preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.afterCallback = undefined;
    mocks.after.mockImplementation((callback: () => Promise<void>) => {
      mocks.afterCallback = callback;
    });
    mocks.writePreview.mockResolvedValue(true);
  });

  it("backfills a missing sidecar after serving a canonical artifact", async () => {
    mocks.getPreview.mockResolvedValue({
      diagram: "flowchart TD",
      lastSuccessfulAt: "2026-07-16T07:00:00.000Z",
      source: "artifact",
    });
    const request = new NextRequest(
      "https://gitdiagram.com/api/diagram-preview?username=acme&repo=demo&lastSuccessfulAt=2026-07-16T07%3A00%3A00.000Z",
    );

    const response = await GET(request);
    await expect(response.json()).resolves.toMatchObject({
      diagram: "flowchart TD",
    });
    expect(mocks.after).toHaveBeenCalledOnce();

    await mocks.afterCallback?.();
    expect(mocks.writePreview).toHaveBeenCalledWith({
      username: "acme",
      repo: "demo",
      diagram: "flowchart TD",
      lastSuccessfulAt: "2026-07-16T07:00:00.000Z",
    });
  });

  it("rejects a malformed repository identifier before reaching storage", async () => {
    const response = await GET(
      new NextRequest(
        "https://gitdiagram.com/api/diagram-preview?username=not%20a%20user&repo=demo",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.getPreview).not.toHaveBeenCalled();
  });

  it("bounds the timestamp so an oversized value cannot reach storage", async () => {
    const response = await GET(
      new NextRequest(
        `https://gitdiagram.com/api/diagram-preview?username=acme&repo=demo&lastSuccessfulAt=${"9".repeat(500)}`,
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.getPreview).not.toHaveBeenCalled();
  });

  it("answers a storage outage with 503 rather than an unhandled failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getPreview.mockRejectedValue(new Error("R2 unavailable"));

    const response = await GET(
      new NextRequest(
        "https://gitdiagram.com/api/diagram-preview?username=acme&repo=demo",
      ),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("does not rewrite a matching sidecar and restores 5-minute fresh + 10-minute stale cache lifetime", async () => {
    mocks.getPreview.mockResolvedValue({
      diagram: "flowchart TD",
      lastSuccessfulAt: "2026-07-16T07:00:00.000Z",
      source: "sidecar",
    });
    const request = new NextRequest(
      "https://gitdiagram.com/api/diagram-preview?username=acme&repo=demo&lastSuccessfulAt=2026-07-16T07%3A00%3A00.000Z",
    );

    const response = await GET(request);

    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.writePreview).not.toHaveBeenCalled();
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
    );
  });

  it("keeps the same 5-minute fresh + 10-minute stale lifetime when lastSuccessfulAt is omitted", async () => {
    mocks.getPreview.mockResolvedValue({
      diagram: "flowchart TD",
      lastSuccessfulAt: "2026-07-16T07:00:00.000Z",
      source: "artifact",
    });
    const request = new NextRequest(
      "https://gitdiagram.com/api/diagram-preview?username=acme&repo=demo",
    );

    const response = await GET(request);

    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
    );
  });

  describe("with the stored layout", () => {
    const diagram = 'flowchart TD\n  api["API"]';
    const layout = { viewBox: { x: 0, y: 0, w: 1, h: 1 }, nodes: [] };
    const ask = (query = "layout=v1") =>
      GET(
        new NextRequest(
          `https://gitdiagram.com/api/diagram-preview?username=acme&repo=demo&${query}`,
        ),
      );

    beforeEach(() => {
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      mocks.getPreview.mockResolvedValue({
        diagram,
        lastSuccessfulAt: "2026-07-16T07:00:00.000Z",
        source: "sidecar",
      });
    });

    it("carries the layout stored for this very diagram", async () => {
      mocks.readStoredLayout.mockResolvedValue({
        version: "v1",
        chartHash: diagramChartHash(diagram),
        layout,
        // The page's server's own: never sent.
        carvings: { version: "cv1", candidates: [] },
      });
      const response = await ask();
      expect(mocks.readStoredLayout).toHaveBeenCalledWith("acme", "demo", "v1");
      await expect(response.json()).resolves.toEqual({
        diagram,
        lastSuccessfulAt: "2026-07-16T07:00:00.000Z",
        layout,
      });
      expect(mocks.after).not.toHaveBeenCalled();
    });

    it("never carries a layout of another diagram, and asks for this one", async () => {
      mocks.readStoredLayout.mockResolvedValue({
        version: "v1",
        chartHash: diagramChartHash("flowchart TD\n  old"),
        layout,
      });
      const body = await (await ask()).json();
      expect(body.layout).toBeUndefined();
      expect(body.layoutMiss).toBe("laid out for an older diagram");
      await mocks.afterCallback?.();
      expect(mocks.requestDiagramLayout).toHaveBeenCalledWith(
        "acme",
        "demo",
        diagramChartHash(diagram),
        "laid out for an older diagram",
      );
    });

    it("asks for a missing layout only within the miss limit", async () => {
      mocks.readStoredLayout.mockResolvedValue(null);
      mocks.layoutMissAllowed.mockResolvedValueOnce(false);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const body = await (await ask()).json();
      expect(body.layoutMiss).toBe("not laid out yet");
      await mocks.afterCallback?.();
      expect(mocks.requestDiagramLayout).not.toHaveBeenCalled();
    });

    it("still answers with the diagram when the layout can't be read", async () => {
      mocks.readStoredLayout.mockRejectedValue(new Error("R2 hiccup"));
      const response = await ask();
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({
        diagram,
        layoutMiss: "storage unavailable",
      });
      expect(mocks.after).not.toHaveBeenCalled();
    });

    it("reads no layout for another release's version", async () => {
      const body = await (await ask("layout=v0")).json();
      expect(mocks.readStoredLayout).not.toHaveBeenCalled();
      expect(body.layoutMiss).toBe("other version");
      expect(mocks.after).not.toHaveBeenCalled();
    });

    it("leaves the layout out when none was asked for", async () => {
      const body = await (await ask("")).json();
      expect(mocks.readStoredLayout).not.toHaveBeenCalled();
      expect(body).not.toHaveProperty("layoutMiss");
    });
  });
});
