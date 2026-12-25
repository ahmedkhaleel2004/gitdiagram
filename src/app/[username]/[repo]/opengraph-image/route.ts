import { notFound, permanentRedirect } from "next/navigation";
import { repositoryName } from "~/lib/repository-name";
import { createRepoSocialImage } from "~/server/og/cards";
import { drawPictureOf } from "~/server/og/emoji";
import { readCardDiagram } from "~/server/og/repo-card-diagram";
import { getRepoSocialMetadata } from "~/server/og/repo-metadata";
import { getRepoPagePath } from "~/server/storage/repo-page-cache";

export const dynamic = "force-static";
export const revalidate = 86400;

export async function GET(
  _request: Request,
  context: { params: Promise<{ username: string; repo: string }> },
) {
  const { username, repo } = await context.params;
  if (username !== username.toLowerCase() || repo !== repo.toLowerCase()) {
    permanentRedirect(`${getRepoPagePath(username, repo)}/opengraph-image`);
  }

  const metadata = await getRepoSocialMetadata(username, repo);
  if (!metadata) notFound();

  // The card spells the repository as GitHub does, when the diagram knows.
  const name = repositoryName(username, repo, metadata.githubName);
  const data = {
    username: name.owner,
    repo: name.repo,
    stargazerCount: metadata.stargazerCount,
    diagram: metadata.diagram
      ? await readCardDiagram(username, repo, metadata.diagram)
      : null,
  };
  let headers = new Headers();
  const { png } = await drawPictureOf(
    data,
    async (card) => {
      const response = await createRepoSocialImage(card);
      headers = response.headers;
      return response;
    },
    `${username}/${repo}`,
  );
  return new Response(new Uint8Array(png), { headers });
}
