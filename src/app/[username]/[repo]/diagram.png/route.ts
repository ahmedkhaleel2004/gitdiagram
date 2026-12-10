import { notFound, permanentRedirect } from "next/navigation";

import { createRepoSocialImage } from "~/server/og/cards";
import { getDiagramPictureData } from "~/server/og/diagram-picture-data";
import { diagramPictureResponse } from "~/server/og/stored-picture";
import { getRepoPagePath } from "~/server/storage/repo-page-cache";

export const runtime = "nodejs";
export const dynamic = "force-static";
export const revalidate = 86400;

/**
 * The README picture of a repository's current diagram. A new diagram
 * revalidates this path (see generation-persistence.ts), so the one URL in a
 * README always shows the latest diagram; the picture itself is drawn once
 * per diagram and stored (src/server/og/stored-picture.ts).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ username: string; repo: string }> },
) {
  const { username, repo } = await context.params;
  if (username !== username.toLowerCase() || repo !== repo.toLowerCase()) {
    permanentRedirect(`${getRepoPagePath(username, repo)}/diagram.png`);
  }

  const data = await getDiagramPictureData(username, repo);
  if (!data) notFound();

  if (data.kind === "card") {
    return createRepoSocialImage({
      username,
      repo,
      defaultBranch: null,
      language: null,
      stargazerCount: data.stargazerCount,
      isPrivate: false,
    });
  }
  // A picture that can't be drawn throws: a plain 500 that is logged
  // (stored-picture.ts) and never cached.
  return diagramPictureResponse({ username, repo, graph: data.graph });
}
