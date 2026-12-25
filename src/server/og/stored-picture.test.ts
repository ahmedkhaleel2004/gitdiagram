// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: undefined as object | undefined,
  createDiagramPicture: vi.fn(),
  getBinaryObject: vi.fn(),
  putBinaryObject: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/cloudflare-context", () => ({
  cloudflareContext: () => mocks.context,
}));
vi.mock("~/server/diagram-layout/store", () => ({
  layoutBucket: () => "public-bucket",
}));
vi.mock("~/server/og/diagram-picture", () => ({
  DIAGRAM_PICTURE_CACHE_HEADERS: { "Cache-Control": "public, max-age=3600" },
  createDiagramPicture: mocks.createDiagramPicture,
}));
vi.mock("~/server/storage/r2", () => ({
  getBinaryObject: mocks.getBinaryObject,
  putBinaryObject: mocks.putBinaryObject,
}));

import { pictureGraphHash, storedPictureKey } from "./picture-keys";
import { diagramPictureResponse } from "./stored-picture";

const graph = { groups: [], nodes: [], edges: [] };
const data = { username: "acme", repo: "demo", graph };
const key = storedPictureKey("v9", "acme", "demo", pictureGraphHash(graph));
const drawn = Buffer.from("drawn png");

describe("README picture storage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("DIAGRAM_PICTURE_VERSION", "v9");
    mocks.context = { env: {} };
    mocks.createDiagramPicture.mockImplementation(
      async () => new Response(new Uint8Array(drawn)),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names a picture by repository, picture version and graph", () => {
    expect(key).toMatch(
      /^diagram-picture\/v1\/acme\/demo\/v9-[0-9a-f]{32}\.png$/,
    );
    expect(pictureGraphHash({ ...graph, edges: [{}] })).not.toBe(
      pictureGraphHash(graph),
    );
  });

  it("answers a stored picture without drawing it", async () => {
    mocks.getBinaryObject.mockResolvedValue(Buffer.from("stored png"));
    const response = await diagramPictureResponse(data);
    expect(mocks.getBinaryObject).toHaveBeenCalledWith("public-bucket", key);
    expect(await response.text()).toBe("stored png");
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(mocks.createDiagramPicture).not.toHaveBeenCalled();
    expect(mocks.putBinaryObject).not.toHaveBeenCalled();
  });

  it("draws a missing picture once and stores it", async () => {
    mocks.getBinaryObject.mockResolvedValue(null);
    const response = await diagramPictureResponse(data);
    expect(await response.text()).toBe("drawn png");
    expect(mocks.createDiagramPicture).toHaveBeenCalledWith(data);
    expect(mocks.putBinaryObject).toHaveBeenCalledWith(
      "public-bucket",
      key,
      drawn,
      "image/png",
    );
  });

  it("still answers when storage fails, and says why", async () => {
    mocks.getBinaryObject.mockRejectedValue(new Error("r2 down"));
    mocks.putBinaryObject.mockRejectedValue(new Error("r2 down"));
    const response = await diagramPictureResponse(data);
    expect(await response.text()).toBe("drawn png");
    const events = vi
      .mocked(console.error)
      .mock.calls.map(([line]) => JSON.parse(String(line)).event);
    expect(events).toEqual([
      "diagram_picture.read_failed",
      "diagram_picture.store_failed",
    ]);
  });

  it("logs and throws a picture it can't draw, storing nothing", async () => {
    mocks.getBinaryObject.mockResolvedValue(null);
    mocks.createDiagramPicture.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("resvg failed"));
          },
        }),
      ),
    );
    await expect(diagramPictureResponse(data)).rejects.toThrow("resvg failed");
    expect(
      JSON.parse(String(vi.mocked(console.error).mock.calls[0]![0])),
    ).toEqual({
      event: "diagram_picture.draw_failed",
      repo: "acme/demo",
      error: "resvg failed",
    });
    expect(mocks.putBinaryObject).not.toHaveBeenCalled();
  });

  it("answers a picture without its emoji, but does not keep it", async () => {
    mocks.getBinaryObject.mockResolvedValue(null);
    mocks.createDiagramPicture
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(new Uint8Array(drawn)));
    const node = { id: "a", label: "🚀 Launcher" };
    const response = await diagramPictureResponse({
      ...data,
      graph: { ...graph, nodes: [node] } as never,
    });
    expect(await response.text()).toBe("drawn png");
    expect(mocks.createDiagramPicture.mock.lastCall![0].graph.nodes).toEqual([
      { id: "a", label: "Launcher" },
    ]);
    expect(mocks.putBinaryObject).not.toHaveBeenCalled();
  });

  it("never touches storage off Cloudflare", async () => {
    mocks.context = undefined;
    const response = await diagramPictureResponse(data);
    expect(await response.text()).toBe("drawn png");
    expect(mocks.getBinaryObject).not.toHaveBeenCalled();
    expect(mocks.putBinaryObject).not.toHaveBeenCalled();
  });
});
