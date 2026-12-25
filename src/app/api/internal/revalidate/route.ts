import { dropEdgeAnswers } from "~/server/edge-answers";
import { refreshVideoPagesHere } from "~/server/explainer/cache";
import { revalidateBrowseIndexCache } from "~/server/browse-index-cache";
import { cronRefusal } from "~/server/http/shared-secret";
import {
  refreshDiagramPagesHere,
  refreshLayoutPagesHere,
} from "~/server/storage/repo-page-refresh";

export const dynamic = "force-dynamic";

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

const isName = (value: unknown): value is string =>
  typeof value === "string" && NAME.test(value);

/**
 * Drops this instance's cached pages for a repository's video, or for its
 * diagram. The render Container (which makes videos on Cloudflare, with a
 * Next cache of its own) calls it with CRON_SECRET after storing a video; see
 * refreshVideoPages. `{ diagram: { username, repo } }` is for a diagram that
 * was replaced in storage from outside the site (an operator repair): it does
 * what a finished diagram run does to the caches, without an IndexNow ping.
 * Render containers send `{ card: { username, repo } }` after storing a layout.
 * Keep that wire format across deploys. The page and card both draw it.
 */
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const refused = cronRefusal(request);
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as {
    video?: { username?: unknown; repo?: unknown };
    diagram?: { username?: unknown; repo?: unknown };
    card?: { username?: unknown; repo?: unknown };
  } | null;
  const card = body?.card;
  if (card && isName(card.username) && isName(card.repo)) {
    refreshLayoutPagesHere(card.username, card.repo);
    return Response.json({ ok: true }, { headers });
  }
  const diagram = body?.diagram;
  if (diagram && isName(diagram.username) && isName(diagram.repo)) {
    refreshDiagramPagesHere(diagram.username, diagram.repo);
    revalidateBrowseIndexCache();
    return Response.json({ ok: true }, { headers });
  }
  const username = body?.video?.username;
  const repo = body?.video?.repo;
  if (!isName(username) || !isName(repo))
    return Response.json(
      {
        ok: false,
        error:
          "Expected { video: { username, repo } }, { diagram: … } or { card: … }.",
      },
      { status: 400, headers },
    );
  refreshVideoPagesHere(username, repo);
  // The kept answer of GET /api/video for this repository (as the page asks
  // for it, and in lowercase).
  await dropEdgeAnswers(
    [
      [username, repo],
      [username.toLowerCase(), repo.toLowerCase()],
    ].map(([owner, name]) => {
      const url = new URL("/api/video", request.url);
      url.searchParams.set("username", owner!);
      url.searchParams.set("repo", name!);
      return url;
    }),
  );
  return Response.json({ ok: true }, { headers });
}
