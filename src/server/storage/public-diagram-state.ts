import "server-only";

import { unstable_cache } from "next/cache";
import { cache } from "react";
import type { DiagramStateResponse } from "~/features/diagram/types";
import { errorText, logEvent } from "~/server/log";
import { getStoredDiagramState } from "~/server/storage/artifact-store";

// The repository page, its metadata, its Markdown twin and the watch page all
// read the public artifact (never the private namespace) straight from R2.
// The pages' finished answers are what is cached (the Markdown is rendered on
// every request and never kept); keeping the artifact in the data cache as
// well copied it into a second R2 bucket, a write each time to save a read
// that costs the same. So nothing here carries a tag: a new diagram refreshes
// those answers by path (repo-page-refresh.ts).

// How long a page rendered without something it failed to read stays cached.
const STORAGE_FAILURE_REVALIDATE_SECONDS = 60;

// A route's ISR lifetime is the shortest revalidate used while rendering it,
// so reading this short-lived entry caches the page for a minute, not 6 h.
// Rethrowing instead would keep the last good page on a revalidation, but on
// a first render (nothing cached yet) Next answers 500, error.tsx or not; and
// connection()/unstable_noStore() fail an ISR render the same way ("Page
// changed from static to dynamic at runtime").
export const shortenPageLifetime = unstable_cache(
  async () => true,
  ["repo-page-storage-failure"],
  { revalidate: STORAGE_FAILURE_REVALIDATE_SECONDS },
);

/**
 * Whether this render is OpenNext's queue remaking a page past its lifetime:
 * visitors have the old page meanwhile and nobody gets this answer, so a
 * failure costs nothing (the queue tries again, the old page stays). OpenNext
 * keeps it per request, for its own signed requests only. Next's
 * `isOnDemandRevalidate` will not do: it is also set while a visitor waits
 * for a page whose old copy expired. False off Cloudflare.
 */
function isBackgroundRender(): boolean {
  const requests = (
    globalThis as {
      __openNextAls?: {
        getStore(): { isISRRevalidation?: boolean } | undefined;
      };
    }
  ).__openNextAls;
  return requests?.getStore()?.isISRRevalidation === true;
}

/**
 * For a render that goes on without something it failed to read: its answer
 * is kept for a minute, not the route's own lifetime. Remaking a page in the
 * background it throws the error instead, which keeps the good page there is.
 */
export async function keepOnlyBriefly(error: unknown): Promise<void> {
  if (isBackgroundRender()) throw error;
  await shortenPageLifetime().catch(() => undefined);
}

export interface PublicDiagramStateRead {
  /** The stored state, or null when there is none (or the read failed). */
  state: DiagramStateResponse | null;
  /** The read failed: nothing is known about the repository. */
  failed: boolean;
  /** Why it failed. */
  error?: unknown;
}

/**
 * The repository's stored public diagram state, for an answer that is never
 * cached (its Markdown twin). A read that still fails after its retries
 * (r2.ts) is logged and never throws, and touches no cache.
 */
export async function readPublicDiagramStateForRequest(
  username: string,
  repo: string,
): Promise<PublicDiagramStateRead> {
  try {
    // No token: only the public namespace is read.
    const state = await getStoredDiagramState({ username, repo });
    return { state: state?.diagram ? state : null, failed: false };
  } catch (error) {
    logEvent("error", "repo_page.stored_state_failed", {
      repository: `${username}/${repo}`,
      error: errorText(error),
    });
    return { state: null, failed: true, error };
  }
}

/**
 * The same read for a page that is cached: after a failed one the page renders
 * without it, and that render is only cached briefly. Remaking a page in the
 * background it does throw, which keeps the good page there is.
 * Deduplicated per request (page and metadata share one read).
 */
export const readPublicDiagramState = cache(
  async (username: string, repo: string): Promise<PublicDiagramStateRead> => {
    const read = await readPublicDiagramStateForRequest(username, repo);
    if (read.failed) await keepOnlyBriefly(read.error);
    return read;
  },
);
