import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getPublicDiagramArtifact } = vi.hoisted(() => ({
  getPublicDiagramArtifact: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/artifact-store", () => ({
  getPublicDiagramArtifact,
}));

import { getRepoSocialMetadata } from "~/server/og/repo-metadata";

function storedArtifact(visibility: "public" | "private" = "public") {
  return {
    version: 1,
    visibility,
    username: "owner",
    repo: "repo",
    stargazerCount: 42,
    diagram: "flowchart TD",
  };
}

describe("getRepoSocialMetadata", () => {
  beforeEach(() => {
    getPublicDiagramArtifact.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses only metadata already stored for a generated public diagram", async () => {
    getPublicDiagramArtifact.mockResolvedValue(storedArtifact());

    await expect(getRepoSocialMetadata("owner", "repo")).resolves.toEqual({
      stargazerCount: 42,
      githubName: null,
      diagram: "flowchart TD",
    });
    expect(getPublicDiagramArtifact).toHaveBeenCalledWith("owner", "repo");
  });

  it("has no star count for a diagram stored before it was kept", async () => {
    getPublicDiagramArtifact.mockResolvedValue({
      ...storedArtifact(),
      stargazerCount: undefined,
    });

    await expect(getRepoSocialMetadata("owner", "repo")).resolves.toMatchObject(
      { stargazerCount: null },
    );
  });

  it("rejects malformed route segments before touching storage", async () => {
    await expect(
      getRepoSocialMetadata("owner name", "repo/name"),
    ).resolves.toBeNull();
    expect(getPublicDiagramArtifact).not.toHaveBeenCalled();
  });

  it("returns no image metadata when a public artifact is missing", async () => {
    getPublicDiagramArtifact.mockResolvedValue(null);

    await expect(getRepoSocialMetadata("owner", "missing")).resolves.toBeNull();
  });

  it("does not expose private artifact metadata", async () => {
    getPublicDiagramArtifact.mockResolvedValue(storedArtifact("private"));

    await expect(getRepoSocialMetadata("owner", "private")).resolves.toBeNull();
  });

  it("records storage failures while returning no metadata", async () => {
    getPublicDiagramArtifact.mockRejectedValue(new Error("R2 unavailable"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(getRepoSocialMetadata("owner", "repo")).resolves.toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("og.repo_metadata.fetch_failed"),
    );
  });
});
