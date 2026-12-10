import { notFound } from "next/navigation";

import { createRepoSocialImage } from "~/server/og/cards";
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
    defaultBranch: metadata.defaultBranch,
    language: metadata.language,
    stargazerCount: metadata.stargazerCount,
    isPrivate: metadata.isPrivate,
  });
}
