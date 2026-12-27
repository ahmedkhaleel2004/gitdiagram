import { revalidatePath, revalidateTag } from "next/cache";

import {
  getPublicDiagramStateCacheTag,
  getRepoPagePath,
  getRequestedRepoPagePath,
} from "./repo-page-cache";

/**
 * Drops every cached copy that shows a repository's stored diagram: the page
 * (as stored, and as the caller spelled it), its link-preview picture, the
 * video's watch page, and the README picture with its cached read of the
 * artifact. The page's Markdown twin is never cached. Every other reader reads
 * the artifact itself while it renders (public-diagram-state.ts), so it has no
 * tag to refresh it by: a new cached answer that shows the diagram must be
 * named here.
 * Call from a request or its after(). Also what /api/internal/revalidate runs
 * when a diagram was replaced from outside the site (an operator repair).
 */
export function refreshDiagramPagesHere(username: string, repo: string): void {
  refreshLayoutPagesHere(username, repo);
  // The watch page spells the repository's name as the stored diagram does.
  revalidatePath(`${getRepoPagePath(username, repo)}/video`);
  // The README picture (diagram.png) always shows the latest diagram.
  revalidatePath(`${getRepoPagePath(username, repo)}/diagram.png`);
  revalidateTag(
    getPublicDiagramStateCacheTag(username, repo),
    // A regenerated diagram must survive the very next reload.
    // "max" serves the previous artifact once while refreshing it.
    { expire: 0 },
  );
}

/**
 * Both the page and its share card draw the stored layout. Either can be
 * cached after the diagram is saved but before the layout is ready. The
 * diagram data and README picture do not change when a layout arrives.
 */
export function refreshLayoutPagesHere(username: string, repo: string): void {
  const paths = new Set([
    getRepoPagePath(username, repo),
    getRequestedRepoPagePath(username, repo),
  ]);
  for (const path of paths) {
    revalidatePath(path);
    revalidatePath(`${path}/opengraph-image`);
  }
}

/**
 * A render container has its own Next cache, so with REVALIDATE_ORIGIN set
 * the site is told to refresh its own (/api/internal/revalidate). Never
 * rejects: a failure is logged as `failedEvent`.
 */
export async function forwardRefresh(
  what: "card" | "video",
  failedEvent: string,
  username: string,
  repo: string,
): Promise<void> {
  const origin = process.env.REVALIDATE_ORIGIN?.trim();
  if (!origin) return;
  try {
    const response = await fetch(new URL("/api/internal/revalidate", origin), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CRON_SECRET?.trim() ?? ""}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ [what]: { username, repo } }),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error(`status ${response.status}`);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: failedEvent,
        repository: `${username}/${repo}`.toLowerCase(),
        error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      }),
    );
  }
}

/** The page and its share card, here and on the site. */
export async function refreshLayoutPages(
  username: string,
  repo: string,
): Promise<void> {
  refreshLayoutPagesHere(username, repo);
  await forwardRefresh(
    "card",
    "og.card_refresh_forward_failed",
    username,
    repo,
  );
}
