import { getCachedRecentBrowseIndex } from "~/server/browse-index-cache";
import { getVideoPage } from "~/server/explainer/catalog";
import { isVideoExplainerEnabled } from "~/server/explainer/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Lightweight keep-warm endpoint hit every minute by Cloudflare cron on the
 * placed `gitdiagram-server` Worker (`aws:ca-central-1`): keeps the 32 MB
 * isolate warm and refreshes its tiny in-memory browse manifest (~110 KB) and
 * /videos Redis catalog without ever loading the 280k full browse snapshot.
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

  const [browseResult, videoResult] = await Promise.allSettled([
    getCachedRecentBrowseIndex(),
    isVideoExplainerEnabled()
      ? getVideoPage({ page: 1 })
      : Promise.resolve(null),
  ]);

  const browse =
    browseResult.status === "fulfilled" ? browseResult.value : null;
  const videos = videoResult.status === "fulfilled" ? videoResult.value : null;

  return Response.json(
    {
      ok: browseResult.status === "fulfilled",
      browse_total: browse?.total ?? null,
      browse_has_relevant: Boolean(browse?.relevant?.length),
      browse_has_starred: Boolean(browse?.starred?.length),
      video_total: videos?.total ?? null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
