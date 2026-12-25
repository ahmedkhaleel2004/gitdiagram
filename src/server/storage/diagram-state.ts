import type {
  DiagramGraph,
  GenerationSessionAudit,
} from "~/features/diagram/graph";
import type { DiagramStateResponse } from "~/features/diagram/types";
import { toStoredSessionSummary } from "~/server/generate/session-audit";
import {
  getStoredDiagramState,
  updateArtifactLatestSessionSummary,
  writeDiagramArtifact,
} from "~/server/storage/artifact-store";
import {
  clearFailureSummary,
  getStoredFailureState,
  writeFailureSummary,
} from "~/server/storage/status-store";
import type { ArtifactVisibility } from "~/server/storage/types";

export async function getDiagramStateRecord(
  username: string,
  repo: string,
  githubPat?: string,
): Promise<DiagramStateResponse> {
  const storedArtifactState = await getStoredDiagramState({
    username,
    repo,
    githubPat,
  });
  if (storedArtifactState) {
    return storedArtifactState;
  }

  const storedFailureState = await getStoredFailureState({
    username,
    repo,
    githubPat,
  });
  if (storedFailureState) {
    return storedFailureState;
  }

  return {
    diagram: null,
    explanation: null,
    graph: null,
    latestSessionAudit: null,
    lastSuccessfulAt: null,
  };
}

export async function persistTerminalSessionAudit(params: {
  username: string;
  repo: string;
  githubPat?: string;
  visibility: ArtifactVisibility;
  audit: GenerationSessionAudit;
}) {
  if (params.audit.status !== "failed" && params.audit.status !== "succeeded") {
    return;
  }

  const slimAudit = toStoredSessionSummary(params.audit);
  const artifactUpdated = await updateArtifactLatestSessionSummary({
    username: params.username,
    repo: params.repo,
    githubPat: params.githubPat,
    visibility: params.visibility,
    latestSessionSummary: slimAudit,
  });

  if (!artifactUpdated && params.audit.status === "failed") {
    await writeFailureSummary({
      username: params.username,
      repo: params.repo,
      githubPat: params.githubPat,
      visibility: params.visibility,
      latestSessionSummary: slimAudit,
    });
    return;
  }

  await clearFailureSummary({
    username: params.username,
    repo: params.repo,
    githubPat: params.githubPat,
    visibility: params.visibility,
  });
}

export async function saveSuccessfulDiagramState(params: {
  username: string;
  repo: string;
  githubPat?: string;
  visibility: ArtifactVisibility;
  stargazerCount: number | null;
  githubName: string | null;
  explanation: string;
  graph: DiagramGraph;
  diagram: string;
  audit: GenerationSessionAudit;
  usedOwnKey: boolean;
}): Promise<boolean> {
  return writeDiagramArtifact({
    username: params.username,
    repo: params.repo,
    githubPat: params.githubPat,
    visibility: params.visibility,
    stargazerCount: params.stargazerCount,
    githubName: params.githubName,
    diagram: params.diagram,
    explanation: params.explanation,
    graph: params.graph,
    generatedAt: params.audit.updatedAt,
    usedOwnKey: params.usedOwnKey,
    latestSessionSummary: toStoredSessionSummary(params.audit),
    lastSuccessfulAt: params.audit.updatedAt,
  });
}
