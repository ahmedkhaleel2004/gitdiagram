import "server-only";

import { unstable_cache } from "next/cache";

import {
  diagramGraphSchema,
  type DiagramGraph,
} from "~/features/diagram/graph";
import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { getPublicDiagramArtifact } from "~/server/storage/artifact-store";
import { getPublicDiagramStateCacheTag } from "~/server/storage/repo-page-cache";

export type DiagramPictureData =
  | { kind: "graph"; graph: DiagramGraph; stargazerCount: number | null }
  // Diagrams stored before the graph format keep only their Mermaid text.
  | { kind: "card"; stargazerCount: number | null };

async function readPictureData(
  username: string,
  repo: string,
): Promise<DiagramPictureData | null> {
  // Only the public namespace is read, so a private repository's diagram can
  // never be drawn here.
  const artifact = await getPublicDiagramArtifact(username, repo);
  if (artifact?.visibility !== "public") return null;
  if (!artifact.diagram) return null;
  const graph = diagramGraphSchema.safeParse(artifact.graph);
  // Diagrams stored before the count was kept have no field at all.
  const raw: unknown = artifact.stargazerCount;
  const stargazerCount =
    typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  return graph.success
    ? { kind: "graph", graph: graph.data, stargazerCount }
    : { kind: "card", stargazerCount };
}

/**
 * What the README picture draws for a public repository, or null. Cached
 * under a tag of the repository's own, which a new diagram revalidates.
 */
export async function getDiagramPictureData(
  username: string,
  repo: string,
): Promise<DiagramPictureData | null> {
  const owner = githubUsernameSchema.safeParse(username);
  const name = githubRepoSchema.safeParse(repo);
  if (!owner.success || !name.success) return null;
  return unstable_cache(
    () => readPictureData(owner.data, name.data),
    ["diagram-picture", owner.data.toLowerCase(), name.data.toLowerCase()],
    {
      revalidate: 86400,
      tags: [getPublicDiagramStateCacheTag(owner.data, name.data)],
    },
  )();
}
