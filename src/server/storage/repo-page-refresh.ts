import { revalidatePath, revalidateTag } from "next/cache";

import {
  getPublicDiagramStateCacheTag,
  getRepoPagePath,
  getRequestedRepoPagePath,
} from "./repo-page-cache";

/**
 * Drops every cached copy that shows a repository's stored diagram: the page
 * (as stored, and as the caller spelled it), its link-preview picture, the
 * README picture and the cached read of the artifact that the page, its
 * metadata and its Markdown twin share. Call from a request or its after().
 * Also what /api/internal/revalidate runs when a diagram was replaced from
 * outside the site (an operator repair).
 */
export function refreshDiagramPagesHere(username: string, repo: string): void {
  const normalizedPath = getRepoPagePath(username, repo);
  const requestedPath = getRequestedRepoPagePath(username, repo);
  revalidatePath(normalizedPath);
  revalidatePath(`${normalizedPath}/opengraph-image`);
  // The README picture (diagram.png) always shows the latest diagram.
  revalidatePath(`${normalizedPath}/diagram.png`);
  if (requestedPath !== normalizedPath) {
    revalidatePath(requestedPath);
    revalidatePath(`${requestedPath}/opengraph-image`);
  }
  revalidateTag(
    getPublicDiagramStateCacheTag(username, repo),
    // A regenerated diagram must survive the very next reload.
    // "max" serves the previous artifact once while refreshing it.
    { expire: 0 },
  );
}

/**
 * Drops this instance's cached share card of a repository (as stored, and
 * as the caller spelled it), and nothing else: it draws the layout stored
 * for the diagram, so a card cached before the layout was stored would show
 * words only until it expired.
 */
export function refreshShareCardHere(username: string, repo: string): void {
  const normalizedPath = getRepoPagePath(username, repo);
  const requestedPath = getRequestedRepoPagePath(username, repo);
  revalidatePath(`${normalizedPath}/opengraph-image`);
  if (requestedPath !== normalizedPath)
    revalidatePath(`${requestedPath}/opengraph-image`);
}

/**
 * refreshShareCardHere, here and, on a render container (whose Next cache
 * is its own), on the site as well: REVALIDATE_ORIGIN is the site's Worker,
 * which holds the card visitors get (/api/internal/revalidate). A failure is
 * logged; the card then refreshes on its own within a day.
 */
export async function refreshShareCard(
  username: string,
  repo: string,
): Promise<void> {
  refreshShareCardHere(username, repo);
  const origin = process.env.REVALIDATE_ORIGIN?.trim();
  if (!origin) return;
  try {
    const response = await fetch(new URL("/api/internal/revalidate", origin), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CRON_SECRET?.trim() ?? ""}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ card: { username, repo } }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error(`status ${response.status}`);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "og.card_refresh_forward_failed",
        repository: `${username}/${repo}`.toLowerCase(),
        error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      }),
    );
  }
}
