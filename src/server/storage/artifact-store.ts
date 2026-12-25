import { createHash } from "node:crypto";

import type { DiagramStateResponse } from "~/features/diagram/types";
import type { GenerationSessionAudit } from "~/features/diagram/graph";
import { toStoredSessionSummary } from "~/server/generate/session-audit";
import {
  getPublicPreviewKey,
  getReadLocations,
  getPublicLocation,
  getWriteLocation,
  type StorageLocation,
} from "~/server/storage/cache-key";
import {
  getJsonObject,
  putJsonObject,
  R2_REQUEST_TIMEOUT_MS,
} from "~/server/storage/r2";
import { withDistributedLock } from "~/server/storage/distributed-lock";
import type {
  ArtifactVisibility,
  DiagramArtifact,
  PublicDiagramPreview,
} from "~/server/storage/types";

// Artifact replacement performs a serialized R2 read and write. Keep the
// lease comfortably above both request timeout budgets, and let contenders
// wait long enough for one normal replacement to finish.
const ARTIFACT_LOCK_TTL_MS = R2_REQUEST_TIMEOUT_MS * 2 + 25_000;
const ARTIFACT_LOCK_WAIT_MS = R2_REQUEST_TIMEOUT_MS * 2 + 10_000;

function getArtifactLockKey(location: StorageLocation): string {
  const digest = createHash("sha256")
    .update(`${location.bucket}:${location.artifactKey}`)
    .digest("hex");
  return `lock:v1:artifact:${digest}`;
}

function shouldReplaceSessionSummary(
  current: GenerationSessionAudit,
  incoming: GenerationSessionAudit,
): boolean {
  const sameSession = current.sessionId === incoming.sessionId;
  const currentTimestamp = Date.parse(
    sameSession ? current.updatedAt : current.createdAt,
  );
  const incomingTimestamp = Date.parse(
    sameSession ? incoming.updatedAt : incoming.createdAt,
  );

  if (!Number.isFinite(incomingTimestamp)) {
    return false;
  }
  if (!Number.isFinite(currentTimestamp)) {
    return true;
  }
  if (incomingTimestamp !== currentTimestamp) {
    return incomingTimestamp > currentTimestamp;
  }

  return sameSession || incoming.sessionId > current.sessionId;
}

function toDiagramStateResponse(
  artifact: DiagramArtifact,
): DiagramStateResponse {
  return {
    diagram: artifact.diagram,
    explanation: artifact.explanation,
    graph: artifact.graph,
    // Older artifacts predate compact summaries and can contain a second graph
    // plus the entire event timeline. Normalize reads without rewriting R2.
    latestSessionAudit: toStoredSessionSummary(artifact.latestSessionSummary),
    lastSuccessfulAt: artifact.lastSuccessfulAt,
    visibility: artifact.visibility,
    ...(artifact.githubName ? { githubName: artifact.githubName } : {}),
  };
}

async function getArtifactForLocation(
  location: StorageLocation,
): Promise<DiagramArtifact | null> {
  return getJsonObject<DiagramArtifact>(location.bucket, location.artifactKey);
}

export async function getStoredDiagramArtifact(params: {
  username: string;
  repo: string;
  githubPat?: string;
}): Promise<{
  artifact: DiagramArtifact;
  location: StorageLocation;
} | null> {
  for (const location of getReadLocations(params)) {
    const artifact = await getArtifactForLocation(location);
    if (artifact) {
      return { artifact, location };
    }
  }

  return null;
}

/**
 * The stored diagram for a public repository, read from the public namespace
 * only. For callers that carry no GitHub token and must never reach a private
 * artifact (the MCP server).
 */
export async function getPublicDiagramArtifact(
  username: string,
  repo: string,
): Promise<DiagramArtifact | null> {
  return getArtifactForLocation(getPublicLocation(username, repo));
}

export async function getStoredDiagramState(params: {
  username: string;
  repo: string;
  githubPat?: string;
}): Promise<DiagramStateResponse | null> {
  const result = await getStoredDiagramArtifact(params);
  if (!result) {
    return null;
  }

  return toDiagramStateResponse(result.artifact);
}

export async function getPublicDiagramPreview(params: {
  username: string;
  repo: string;
  expectedLastSuccessfulAt?: string;
}): Promise<{
  diagram: string;
  lastSuccessfulAt: string;
  source: "artifact" | "sidecar";
} | null> {
  const location = getPublicLocation(params.username, params.repo);
  if (params.expectedLastSuccessfulAt) {
    const preview = await getJsonObject<PublicDiagramPreview>(
      location.bucket,
      getPublicPreviewKey(params.username, params.repo),
    );
    if (
      preview?.diagram &&
      preview.lastSuccessfulAt === params.expectedLastSuccessfulAt
    ) {
      return {
        diagram: preview.diagram,
        lastSuccessfulAt: preview.lastSuccessfulAt,
        source: "sidecar",
      };
    }
  }

  const artifact = await getArtifactForLocation(location);
  if (!artifact?.diagram) {
    return null;
  }

  return {
    diagram: artifact.diagram,
    lastSuccessfulAt: artifact.lastSuccessfulAt,
    source: "artifact",
  };
}

export async function writePublicDiagramPreview(params: {
  username: string;
  repo: string;
  diagram: string;
  lastSuccessfulAt: string;
}): Promise<boolean> {
  const location = getPublicLocation(params.username, params.repo);

  // Deliberately reuses the canonical artifact's lock: the sidecar is only
  // valid while its artifact is canonical, so the read-check-write below must
  // serialize against writeDiagramArtifact for the same repo. The sidecar key
  // itself lives in a separate namespace (see getPublicPreviewKey) and is
  // never written under any other lock.
  return withDistributedLock({
    key: getArtifactLockKey(location),
    ttlMs: ARTIFACT_LOCK_TTL_MS,
    waitMs: ARTIFACT_LOCK_WAIT_MS,
    callback: async () => {
      const artifact = await getArtifactForLocation(location);
      if (
        !artifact ||
        artifact.lastSuccessfulAt !== params.lastSuccessfulAt ||
        artifact.diagram !== params.diagram
      ) {
        return false;
      }

      await putJsonObject(
        location.bucket,
        getPublicPreviewKey(params.username, params.repo),
        {
          version: 1,
          username: params.username.trim().toLowerCase(),
          repo: params.repo.trim().toLowerCase(),
          diagram: params.diagram,
          lastSuccessfulAt: params.lastSuccessfulAt,
        } satisfies PublicDiagramPreview,
      );
      return true;
    },
  });
}

export async function writeDiagramArtifact(params: {
  username: string;
  repo: string;
  githubPat?: string;
  visibility: ArtifactVisibility;
  stargazerCount: number | null;
  githubName?: string | null;
  diagram: string;
  explanation: string;
  graph: GenerationSessionAudit["graph"];
  generatedAt: string;
  usedOwnKey: boolean;
  latestSessionSummary: GenerationSessionAudit;
  lastSuccessfulAt: string;
}): Promise<boolean> {
  const location = getWriteLocation(params);

  const artifact: DiagramArtifact = {
    version: 1,
    visibility: params.visibility,
    username: params.username,
    repo: params.repo,
    stargazerCount: params.stargazerCount,
    ...(params.githubName ? { githubName: params.githubName } : {}),
    diagram: params.diagram,
    explanation: params.explanation,
    graph: params.graph,
    generatedAt: params.generatedAt,
    usedOwnKey: params.usedOwnKey,
    latestSessionSummary: params.latestSessionSummary,
    lastSuccessfulAt: params.lastSuccessfulAt,
  };

  return withDistributedLock({
    key: getArtifactLockKey(location),
    ttlMs: ARTIFACT_LOCK_TTL_MS,
    waitMs: ARTIFACT_LOCK_WAIT_MS,
    callback: async () => {
      const currentArtifact = await getArtifactForLocation(location);
      if (
        currentArtifact &&
        !shouldReplaceSessionSummary(
          currentArtifact.latestSessionSummary,
          artifact.latestSessionSummary,
        )
      ) {
        return false;
      }

      await putJsonObject(location.bucket, location.artifactKey, artifact);
      return true;
    },
  });
}

export async function updateArtifactLatestSessionSummary(params: {
  username: string;
  repo: string;
  githubPat?: string;
  visibility: ArtifactVisibility;
  latestSessionSummary: GenerationSessionAudit;
}): Promise<boolean> {
  const location = getWriteLocation(params);

  return withDistributedLock({
    key: getArtifactLockKey(location),
    ttlMs: ARTIFACT_LOCK_TTL_MS,
    waitMs: ARTIFACT_LOCK_WAIT_MS,
    callback: async () => {
      const artifact = await getArtifactForLocation(location);
      if (!artifact) {
        return false;
      }

      if (
        !shouldReplaceSessionSummary(
          artifact.latestSessionSummary,
          params.latestSessionSummary,
        )
      ) {
        return true;
      }

      await putJsonObject(location.bucket, location.artifactKey, {
        ...artifact,
        latestSessionSummary: params.latestSessionSummary,
      } satisfies DiagramArtifact);
      return true;
    },
  });
}

/**
 * Records how GitHub spells a stored public diagram's repository
 * (scripts/backfill-repository-names.ts, for diagrams made before
 * generations kept it). Changes nothing else, and nothing when the artifact
 * is missing or already says so. Returns whether it wrote.
 */
export async function setPublicArtifactGithubName(params: {
  username: string;
  repo: string;
  githubName: string;
}): Promise<boolean> {
  const location = getPublicLocation(params.username, params.repo);

  return withDistributedLock({
    key: getArtifactLockKey(location),
    ttlMs: ARTIFACT_LOCK_TTL_MS,
    waitMs: ARTIFACT_LOCK_WAIT_MS,
    callback: async () => {
      const artifact = await getArtifactForLocation(location);
      if (!artifact || artifact.githubName === params.githubName) return false;
      await putJsonObject(location.bucket, location.artifactKey, {
        ...artifact,
        githubName: params.githubName,
      } satisfies DiagramArtifact);
      return true;
    },
  });
}
