import { BROWSE_PAGE_SIZE } from "~/features/browse/catalog";
import {
  getCachedRecentBrowseIndex,
  warmBrowseSearchIndex,
} from "~/server/browse-index-cache";
import { warmVideoCatalogFromIndex } from "~/server/explainer/catalog";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { cronRefusal } from "~/server/http/shared-secret";
import { errorText } from "~/server/log";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Lightweight keep-warm endpoint hit every minute by Cloudflare cron on the
 * placed `gitdiagram-server` Worker (`aws:ca-central-1`): keeps the 19 MB
 * isolate warm and refreshes its tiny in-memory browse manifest (~110 KB) and
 * Redis video index without ever loading the 280k full browse snapshot or
 * scanning R2 for videos.
 */
export async function GET(request: Request) {
  const refused = cronRefusal(request);
  if (refused) return refused;

  const latest = new URL(request.url).searchParams.get("latest") === "1";
  const videoEnabled = isVideoExplainerEnabled();
  const [browseResult, videoResult, searchResult] = await Promise.allSettled([
    getCachedRecentBrowseIndex({ refresh: latest }),
    videoEnabled ? warmVideoCatalogFromIndex() : Promise.resolve(null),
    // Searches answer from the shared copy of the index at once.
    warmBrowseSearchIndex(),
  ]);

  const browse =
    browseResult.status === "fulfilled" ? browseResult.value : null;
  const videos = videoResult.status === "fulfilled" ? videoResult.value : null;
  const browseOk = browseResult.status === "fulfilled" && browse !== null;
  const videoOk =
    !videoEnabled ||
    (videoResult.status === "fulfilled" && videos?.ready === true);
  const ok = browseOk && videoOk;

  return Response.json(
    {
      ok,
      browse_ok: browseOk,
      browse_total: browse?.total ?? null,
      ...(latest &&
        browse && {
          recent: browse.entries
            .slice(0, BROWSE_PAGE_SIZE)
            .map(({ username, repo }) => ({ username, repo })),
        }),
      browse_has_relevant: Boolean(browse?.relevant?.length),
      browse_has_starred: Boolean(browse?.starred?.length),
      ...(browseResult.status === "rejected" && {
        browse_error: errorText(browseResult.reason, 160),
      }),
      search_index_loaded:
        searchResult.status === "fulfilled" ? searchResult.value : false,
      ...(searchResult.status === "rejected" && {
        search_index_error: errorText(searchResult.reason, 160),
      }),
      video_ok: videoOk,
      video_ready: videos?.ready ?? (videoEnabled ? false : null),
      video_total: videos?.total ?? null,
      ...(videoResult.status === "rejected" && {
        video_error: errorText(videoResult.reason, 160),
      }),
    },
    {
      status: ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
