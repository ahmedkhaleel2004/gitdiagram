import "server-only";

import { revalidatePath, revalidateTag } from "next/cache";
import { forwardRefresh } from "~/server/storage/repo-page-refresh";

// A new video for a repository replaces the stored one. The version it
// replaced keeps its files until the next regeneration, so open tabs still
// play; older versions are deleted (see pruneVideoFiles). The pages that
// name the video are refreshed here.

const repoKey = (username: string, repo: string) =>
  `${username.toLowerCase()}/${repo.toLowerCase()}`;

export const VIDEO_CATALOG_TAG = "explainer-video-catalog";

/** The watch page's summary of a repository's video (title, poster). */
export const videoSummaryTag = (username: string, repo: string) =>
  `explainer-video-summary:${repoKey(username, repo)}`;

/**
 * Marks an answer that names a repository's current video. The edge keeps a
 * tagged answer only briefly (cloudflare/edge-answers.ts), since nothing
 * tells every location when the video is replaced.
 */
export const videoResponseTag = (username: string, repo: string) =>
  `video/${repoKey(username, repo)}`;

/**
 * Refresh the pages that name the video: its watch page (link preview, poster
 * and MP4) and the /videos gallery. The repository's Markdown links it too, but
 * is never cached. Call from a request, or its after().
 *
 * On Cloudflare the video routes run in the render Container, whose Next
 * cache is its own: with REVALIDATE_ORIGIN set, the site (the Worker, which
 * holds the pages visitors get) is told to do the same. Await it (it never
 * rejects) before the work ends: a container with none left may stop, and a
 * lost request leaves the old pages up for hours.
 */
export function refreshVideoPages(
  username: string,
  repo: string,
): Promise<void> {
  refreshVideoPagesHere(username, repo);
  return forwardRefresh(
    "video",
    "video.cache_refresh_forward_failed",
    username,
    repo,
  );
}

/** This instance's own cache (also what /api/internal/revalidate runs). */
export function refreshVideoPagesHere(username: string, repo: string): void {
  revalidateTag(videoSummaryTag(username, repo), { expire: 0 });
  revalidateTag(VIDEO_CATALOG_TAG, "max");
  revalidatePath(`/${repoKey(username, repo)}/video`);
}
