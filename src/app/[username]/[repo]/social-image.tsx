import { notFound } from "next/navigation";

import { createRepoSocialImage } from "~/server/og/cards";
import { readCardDiagram } from "~/server/og/repo-card-diagram";
import { getRepoSocialMetadata } from "~/server/og/repo-metadata";
import { repositoryName } from "~/lib/repository-name";

type RepoImageProps = {
  params: Promise<{ username: string; repo: string }>;
};

export async function renderRepoSocialImage({ params }: RepoImageProps) {
  const { username, repo } = await params;
  const metadata = await getRepoSocialMetadata(username, repo);
  if (!metadata) {
    notFound();
  }

  // The card spells the repository as GitHub does, when the diagram knows.
  const name = repositoryName(username, repo, metadata.githubName);
  return createRepoSocialImage({
    username: name.owner,
    repo: name.repo,
    stargazerCount: metadata.stargazerCount,
    diagram: metadata.diagram
      ? await readCardDiagram(username, repo, metadata.diagram)
      : null,
  });
}
