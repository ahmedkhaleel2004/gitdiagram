import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Compute from "~/server/diagram-layout/compute";

const {
  computeDiagramLayout,
  readStoredLayout,
  writeStoredLayout,
  artifact,
  refreshLayoutPages,
} = vi.hoisted(() => ({
  computeDiagramLayout: vi.fn(),
  readStoredLayout: vi.fn(),
  writeStoredLayout: vi.fn(),
  artifact: vi.fn(),
  refreshLayoutPages: vi.fn(async () => undefined),
}));
vi.mock("server-only", () => ({}));
vi.mock("~/server/diagram-layout/compute", async (importOriginal) => ({
  ...(await importOriginal<typeof Compute>()),
  computeDiagramLayout,
}));
vi.mock("~/server/diagram-layout/store", async () => ({
  currentCarvingVersion: () => "cv1",
  currentLayoutVersion: () => "lv1",
  diagramChartHash: (await import("~/server/diagram-layout/keys"))
    .diagramChartHash,
  readStoredLayout,
  writeStoredLayout,
}));
vi.mock("~/server/storage/artifact-store", () => ({
  getPublicDiagramArtifact: artifact,
}));
vi.mock("~/server/storage/repo-page-refresh", () => ({ refreshLayoutPages }));
vi.mock("~/server/explainer/render-origin", () => ({
  internalOrigin: () => "http://127.0.0.1:3000",
}));

import {
  chart,
  layout,
  widthsFor,
} from "~/features/diagram/first-drawing.fixture";
import { prepareFirstDrawing } from "~/features/diagram/first-drawing";
import { DiagramLayoutError } from "~/server/diagram-layout/compute";
import { LAYOUT_BUSY_HEADER } from "../../../../../workers/render/src/router";
import { POST } from "./route";

const ask = (body: Record<string, unknown> = {}) =>
  POST(
    new Request("http://x/api/internal/diagram-layout", {
      method: "POST",
      headers: { authorization: "Bearer secret" },
      body: JSON.stringify({
        username: "acme",
        repo: "demo",
        version: "lv1",
        ...body,
      }),
    }),
  );

describe("POST /api/internal/diagram-layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "secret");
    artifact.mockResolvedValue({
      diagram: "flowchart TD",
      visibility: "public",
    });
    readStoredLayout.mockResolvedValue(null);
  });

  it("answers busy at once, so the asker tries later", async () => {
    computeDiagramLayout.mockRejectedValue(
      new DiagramLayoutError("a film segment is rendering here", "busy"),
    );
    const response = await ask();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(writeStoredLayout).not.toHaveBeenCalled();
    expect(refreshLayoutPages).not.toHaveBeenCalled();
  });

  it("refuses a diagram this release cannot lay out", async () => {
    computeDiagramLayout.mockRejectedValue(
      new DiagramLayoutError(
        "Laying the diagram out took over 45 s.",
        "refused",
      ),
    );
    const response = await ask();
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      ok: false,
      reason: "Laying the diagram out took over 45 s.",
    });
  });

  it("names the version it laid out, and refuses another", async () => {
    computeDiagramLayout.mockResolvedValue({
      layout: { nodes: [] },
      text: {},
    });
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "laid out",
      version: "lv1",
    });
    expect(writeStoredLayout).toHaveBeenCalledBefore(refreshLayoutPages);
    expect(refreshLayoutPages).toHaveBeenCalledWith("acme", "demo");
    expect((await ask({ version: "lv0" })).status).toBe(409);
    expect(refreshLayoutPages).toHaveBeenCalledOnce();
  });

  it("stores what the page will weigh with the layout, and the layout alone when that fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const text = widthsFor(layout);
    artifact.mockResolvedValue({ diagram: chart, visibility: "public" });
    computeDiagramLayout.mockResolvedValue({ layout, text });
    expect((await ask()).status).toBe(200);
    const [, , record] = writeStoredLayout.mock.calls[0] as [
      string,
      string,
      { layout: unknown; carvings: unknown },
    ];
    // Read back by the page, nothing is left to work out.
    const read = JSON.parse(JSON.stringify(record)) as typeof record;
    expect(prepareFirstDrawing(read, chart, "cv1")).toMatchObject({
      carved: null,
    });

    computeDiagramLayout.mockResolvedValue({ layout, text: undefined });
    expect((await ask()).status).toBe(200);
    expect(writeStoredLayout.mock.calls[1]![2]).not.toHaveProperty("carvings");
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("no text widths"),
    );
  });
});

describe("the mark on a busy answer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "secret");
    artifact.mockResolvedValue({
      diagram: "flowchart TD",
      visibility: "public",
    });
    readStoredLayout.mockResolvedValue(null);
  });

  it("is the one the render router looks for, and on no other refusal", async () => {
    computeDiagramLayout.mockRejectedValueOnce(
      new DiagramLayoutError("3 layouts running and 3 waiting here", "busy"),
    );
    expect((await ask()).headers.has(LAYOUT_BUSY_HEADER)).toBe(true);
    computeDiagramLayout.mockRejectedValueOnce(
      new DiagramLayoutError("The layout does not check out.", "refused"),
    );
    expect((await ask()).headers.has(LAYOUT_BUSY_HEADER)).toBe(false);
  });
});
