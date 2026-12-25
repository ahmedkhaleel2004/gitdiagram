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
