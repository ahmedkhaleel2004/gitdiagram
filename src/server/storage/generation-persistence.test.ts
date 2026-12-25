// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  saveSuccessfulDiagramState: vi.fn(),
  persistTerminalSessionAudit: vi.fn(),
  clearSuccessfulDiagramFailureSummary: vi.fn(),
  updatePublicBrowseIndexForSuccessfulDiagram: vi.fn(),
  writePublicDiagramPreview: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  revalidateBrowseIndexCache: vi.fn(),
  notifyIndexNow: vi.fn(() => Promise.resolve()),
  requestDiagramLayout: vi.fn(() => Promise.resolve()),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
}));
vi.mock("~/server/browse-index-cache", () => ({
  revalidateBrowseIndexCache: mocks.revalidateBrowseIndexCache,
}));
vi.mock("~/server/storage/diagram-state", () => ({
  saveSuccessfulDiagramState: mocks.saveSuccessfulDiagramState,
  persistTerminalSessionAudit: mocks.persistTerminalSessionAudit,
  clearSuccessfulDiagramFailureSummary:
    mocks.clearSuccessfulDiagramFailureSummary,
  updatePublicBrowseIndexForSuccessfulDiagram:
    mocks.updatePublicBrowseIndexForSuccessfulDiagram,
}));
vi.mock("~/server/visibility/indexnow", () => ({
  notifyIndexNow: mocks.notifyIndexNow,
}));
vi.mock("~/server/diagram-layout/request", () => ({
  requestDiagramLayout: mocks.requestDiagramLayout,
}));
vi.mock("~/server/storage/artifact-store", () => ({
  writePublicDiagramPreview: mocks.writePublicDiagramPreview,
}));

import { persistGenerationResult } from "~/server/storage/generation-persistence";

const audit = {
  sessionId: "session-1",
  status: "succeeded" as const,
  stage: "complete",
  provider: "openai",
  model: "gpt-5.6-terra",
  graph: null,
  graphAttempts: [],
  stageUsages: [],
  timeline: [],
  createdAt: "2026-07-16T07:00:00.000Z",
  updatedAt: "2026-07-16T07:00:00.000Z",
};

const successfulDiagramState = {
  stargazerCount: 3,
  githubName: "acme/demo",
  language: "TypeScript",
  explanation: "explanation",
  graph: { groups: [], nodes: [], edges: [] },
  diagram: "flowchart TD",
};

function baseParams() {
  return {
    username: "Acme",
    repo: "Demo",
    audit,
    successfulDiagramState,
    usedOwnKey: false,
    postResponseTasks: [] as Array<() => Promise<void>>,
    recordTiming: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveSuccessfulDiagramState.mockResolvedValue(true);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("persistGenerationResult", () => {
  it("skips a private repository the caller did not authenticate for", async () => {
    // The server's own GitHub credential can reach private repositories. The
    // public bucket would expose the result and the private bucket is keyed by
    // the caller's token, so there is no destination at all.
    const warning = await persistGenerationResult({
      ...baseParams(),
      visibility: "private",
      githubPat: undefined,
    });

    expect(mocks.saveSuccessfulDiagramState).not.toHaveBeenCalled();
    expect(mocks.persistTerminalSessionAudit).not.toHaveBeenCalled();
    expect(warning).toMatch(/cannot be cached/u);
  });

  it("persists a private repository when the caller supplied a token", async () => {
    const params = {
      ...baseParams(),
      visibility: "private" as const,
      githubPat: "caller-token",
    };
    await persistGenerationResult(params);
    for (const task of params.postResponseTasks) {
      await task();
    }

    expect(mocks.saveSuccessfulDiagramState).toHaveBeenCalledWith(
      expect.objectContaining({ visibility: "private" }),
    );
    // A private repository's page is never announced to search engines,
    // and its diagram is never laid out on the server.
    expect(mocks.notifyIndexNow).not.toHaveBeenCalled();
    expect(mocks.requestDiagramLayout).not.toHaveBeenCalled();
  });

  it("expires saved diagram data and revalidates pages for both URL casings", async () => {
    const params = { ...baseParams(), visibility: "public" as const };

    await persistGenerationResult(params);
    for (const task of params.postResponseTasks) {
      await task();
    }

    // Storage lowercases, but the route-level ISR entry is keyed on the URL as
    // requested, so a visitor at /Acme/Demo would otherwise hold stale HTML.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/acme/demo");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/Acme/Demo");
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/acme/demo/opengraph-image",
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/Acme/Demo/opengraph-image",
    );
    // The README picture is served only on the lowercase path.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/acme/demo/diagram.png");
    expect(mocks.revalidateTag).toHaveBeenCalledWith(
      "public-diagram-state:acme:demo",
      { expire: 0 },
    );
    // Search engines hear about the page once, at its canonical address.
    expect(mocks.notifyIndexNow).toHaveBeenCalledTimes(1);
    expect(mocks.notifyIndexNow).toHaveBeenCalledWith([
      "https://gitdiagram.com/acme/demo",
    ]);
    // Its layout is worked out ahead of time, for the next visit.
    expect(mocks.requestDiagramLayout).toHaveBeenCalledWith(
      "Acme",
      "Demo",
      expect.stringMatching(/^[0-9a-f]{32}$/),
      "new diagram",
    );
  });

  it.each([
    ["keeps the loaded browse index when the entry was only queued", false],
    ["drops the loaded browse index once a new one is written", true],
  ])("%s", async (_name, written) => {
    mocks.updatePublicBrowseIndexForSuccessfulDiagram.mockResolvedValueOnce(
      written,
    );
    const params = { ...baseParams(), visibility: "public" as const };
    await persistGenerationResult(params);
    for (const task of params.postResponseTasks) await task();

    expect(
      mocks.updatePublicBrowseIndexForSuccessfulDiagram,
    ).toHaveBeenCalledOnce();
    expect(mocks.revalidateBrowseIndexCache).toHaveBeenCalledTimes(
      written ? 1 : 0,
    );
  });

  it("revalidates each route once when the request was already normalized", async () => {
    const params = {
      ...baseParams(),
      username: "acme",
      repo: "demo",
      visibility: "public" as const,
    };

    await persistGenerationResult(params);
    for (const task of params.postResponseTasks) {
      await task();
    }

    const paths = mocks.revalidatePath.mock.calls.map(([path]) => path);
    expect(paths).toEqual([...new Set(paths)]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/acme/demo");
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/acme/demo/opengraph-image",
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/acme/demo/diagram.png");
  });
});
