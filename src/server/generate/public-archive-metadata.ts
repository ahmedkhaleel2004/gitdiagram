import { z } from "zod";

import type { RepositoryArchive } from "./repository-archive";

const query = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner visibility defaultBranchRef { name target { oid } }
    stargazerCount description primaryLanguage { name }
    repositoryTopics(first: 20) { nodes { topic { name } } }
  }
}`;

const named = z.object({ name: z.string().min(1) });
const answer = z.object({
  errors: z.never().optional(),
  data: z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      visibility: z.literal("PUBLIC"),
      defaultBranchRef: named.extend({ target: z.object({ oid: z.string() }) }),
      stargazerCount: z.number().int().nonnegative(),
      description: z.string().nullable(),
      primaryLanguage: named.nullable(),
      repositoryTopics: z.object({
        nodes: z.array(z.object({ topic: named })),
      }),
    }),
  }),
});

/** Only rescue an already complete, anonymous archive when REST is down.
 * GraphQL must confirm both public visibility and the exact downloaded HEAD. */
export async function publicArchiveMetadata(
  owner: string,
  name: string,
  archive: RepositoryArchive,
  headers: HeadersInit,
  signal?: AbortSignal,
) {
  const commit = archive.commit();
  const requestHeaders = new Headers(headers);
  if (
    !commit ||
    !requestHeaders.has("authorization") ||
    !(await Promise.race([archive.done, false])) ||
    !archive.entries.length
  )
    return null;

  const timeout = AbortSignal.timeout(3000);
  requestHeaders.set("content-type", "application/json");
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify({ query, variables: { owner, name } }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: "no-store",
    redirect: "manual",
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const result = answer.safeParse(await response.json());
  if (!result.success) return null;
  const repo = result.data.data.repository;
  if (
    repo.nameWithOwner.toLowerCase() !== `${owner}/${name}`.toLowerCase() ||
    repo.defaultBranchRef.target.oid !== commit
  )
    return null;

  return {
    defaultBranch: repo.defaultBranchRef.name,
    isPrivate: false,
    stargazerCount: repo.stargazerCount,
    fullName: repo.nameWithOwner,
    description: repo.description ?? undefined,
    language: repo.primaryLanguage?.name,
    topics: repo.repositoryTopics.nodes.map(({ topic }) => topic.name),
  };
}
