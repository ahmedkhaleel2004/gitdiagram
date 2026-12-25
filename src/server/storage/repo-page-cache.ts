import {
  scheduledSponsorCampaigns,
  type SponsorCampaign,
} from "~/lib/sponsor-campaign";

function normalizeRepoPathSegment(value: string): string {
  return encodeURIComponent(value.trim().toLowerCase());
}

export function getRepoPagePath(username: string, repo: string): string {
  return `/${normalizeRepoPathSegment(username)}/${normalizeRepoPathSegment(repo)}`;
}

/**
 * The route-level ISR entry is keyed on the URL exactly as it was requested,
 * while storage lowercases everything. Revalidating only the normalized path
 * leaves a visitor who arrived at `/Acme/Demo` on stale HTML, so the caller's
 * own casing has to be invalidated too.
 */
export function getRequestedRepoPagePath(
  username: string,
  repo: string,
): string {
  return `/${encodeURIComponent(username.trim())}/${encodeURIComponent(repo.trim())}`;
}

/**
 * Every address a repository page's Markdown twin is cached under: the plain
 * one, and one per campaign booked with the Markdown placement (markdownRoute
 * in ~/lib/proxy-rules names it in the path). Each is spelled out because
 * revalidatePath with the "[sponsor]" pattern refreshes nothing, or every
 * repository's. The `.md` address is for a copy of the site on plain Node:
 * there Next names a rewritten answer by the address asked for, where the
 * Cloudflare Worker has already rewritten the request. Always lowercase: any
 * other spelling is only a redirect.
 */
export function getRepoMarkdownPaths(username: string, repo: string): string[] {
  const page = getRepoPagePath(username, repo);
  const path = `${page}/llms.txt`;
  const campaigns: readonly SponsorCampaign[] = scheduledSponsorCampaigns;
  return [
    `${page}.md`,
    path,
    ...campaigns
      .filter(({ markdown }) => markdown)
      .map(({ id }) => `${path}/${id}`),
  ];
}

/** On the README picture's cached read of the stored diagram. */
export function getPublicDiagramStateCacheTag(
  username: string,
  repo: string,
): string {
  return `public-diagram-state:${normalizeRepoPathSegment(username)}:${normalizeRepoPathSegment(repo)}`;
}
