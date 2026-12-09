import { getCachedRecentBrowseIndex } from "~/server/browse-index-cache";
import { warmVideoCatalogFromIndex } from "~/server/explainer/catalog";
import { isVideoExplainerEnabled } from "~/server/explainer/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function errorSummary(reason: unknown): string {
  return reason instanceof Error ? reason.message.slice(0, 160) : "unknown";
}

/**
 * Lightweight keep-warm endpoint hit every minute by Cloudflare cron on the
 * placed `gitdiagram-server` Worker (`aws:ca-central-1`): keeps the 32 MB
 * isolate warm and refreshes its tiny in-memory browse manifest (~110 KB) and
 * Redis video index without ever loading the 280k full browse snapshot or
 * scanning R2 for videos.
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (
    !cronSecret ||
    request.headers.get("authorization") !== `Bearer ${cronSecret}`
  ) {
    return Response.json(
      { ok: false, error: "Unauthorized." },
      {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const videoEnabled = isVideoExplainerEnabled();
  const [browseResult, videoResult] = await Promise.allSettled([
    getCachedRecentBrowseIndex(),
    videoEnabled ? warmVideoCatalogFromIndex() : Promise.resolve(null),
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
      browse_has_relevant: Boolean(browse?.relevant?.length),
      browse_has_starred: Boolean(browse?.starred?.length),
      ...(browseResult.status === "rejected" && {
        browse_error: errorSummary(browseResult.reason),
      }),
      video_ok: videoOk,
      video_ready: videos?.ready ?? (videoEnabled ? false : null),
      video_total: videos?.total ?? null,
      ...(videoResult.status === "rejected" && {
        video_error: errorSummary(videoResult.reason),
      }),
    },
    {
      status: ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
