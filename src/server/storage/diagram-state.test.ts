import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ArtifactStoreModule from "~/server/storage/artifact-store";

const { writeDiagramArtifact, clearFailureSummary } = vi.hoisted(() => ({
  writeDiagramArtifact: vi.fn(),
  clearFailureSummary: vi.fn(),
}));

vi.mock("~/server/storage/artifact-store", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof ArtifactStoreModule;

  return {
    ...actual,
    writeDiagramArtifact,
  };
});

vi.mock("~/server/storage/status-store", () => ({
  clearFailureSummary,
}));

import { saveSuccessfulDiagramState } from "~/server/storage/diagram-state";

const baseAudit = {
  sessionId: "session-1",
  status: "succeeded" as const,
  stage: "complete",
  provider: "openai",
  model: "gpt-5.6-terra",
  graph: {
    groups: [],
    nodes: [],
    edges: [],
  },
  graphAttempts: [],
  stageUsages: [],
  timeline: [],
  createdAt: "2026-03-29T12:00:00.000Z",
  updatedAt: "2026-03-29T12:00:00.000Z",
};

describe("saveSuccessfulDiagramState", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeDiagramArtifact.mockResolvedValue(true);
  });

  it("persists the public artifact", async () => {
    await saveSuccessfulDiagramState({
      username: "Acme",
      repo: "Demo",
      visibility: "public",
      stargazerCount: 42,
      githubName: "Acme/Demo",
      explanation: "Explanation",
      graph: {
        groups: [],
        nodes: [],
        edges: [],
      },
      diagram: "flowchart TD\nA-->B",
      audit: baseAudit,
      usedOwnKey: false,
    });

    expect(writeDiagramArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        stargazerCount: 42,
        githubName: "Acme/Demo",
      }),
    );
  });

  it("does not clear a newer failure when an older success loses artifact ordering", async () => {
    writeDiagramArtifact.mockResolvedValue(false);

    await expect(
      saveSuccessfulDiagramState({
        username: "Acme",
        repo: "Demo",
        visibility: "public",
        stargazerCount: 42,
        githubName: null,
        explanation: "Stale explanation",
        graph: {
          groups: [],
          nodes: [],
          edges: [],
        },
        diagram: "flowchart TD\nStale-->Result",
        audit: baseAudit,
        usedOwnKey: false,
      }),
    ).resolves.toBe(false);

    expect(clearFailureSummary).not.toHaveBeenCalled();
  });
});
