import "server-only";

import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { errorText, logEvent } from "~/server/log";
import { getPublicDiagramArtifact } from "~/server/storage/artifact-store";

export type RepoSocialMetadata = {
  stargazerCount: number | null;
  /** "owner/Repo" as GitHub spells it, when the stored diagram knows. */
  githubName: string | null;
  /** The stored diagram's Mermaid source (the share card draws it). */
  diagram: string | null;
};

export async function getRepoSocialMetadata(
  username: string,
  repo: string,
): Promise<RepoSocialMetadata | null> {
  const parsedUsername = githubUsernameSchema.safeParse(username);
  const parsedRepo = githubRepoSchema.safeParse(repo);
  if (!parsedUsername.success || !parsedRepo.success) {
    return null;
  }

  try {
    const artifact = await getPublicDiagramArtifact(
      parsedUsername.data,
      parsedRepo.data,
    );
    if (artifact?.visibility !== "public") {
      return null;
    }

    return {
      // Diagrams stored before the count was kept have no field at all.
      stargazerCount: artifact.stargazerCount ?? null,
      githubName: artifact.githubName ?? null,
      diagram: artifact.diagram || null,
    };
  } catch (error) {
    logEvent("warn", "og.repo_metadata.fetch_failed", {
      error: errorText(error),
    });

    return null;
  }
}
