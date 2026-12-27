import "server-only";

import { diagramReadout } from "~/features/diagram/readout";
import {
  missingDiagramMarkdown,
  repositoryMarkdown,
  type MarkdownSponsor,
} from "~/features/diagram/markdown";
import { HIDDEN_FROM_GOOGLE_HEADER } from "~/features/seo/google-index";
import { repositoryName } from "~/lib/repository-name";
import { SITE_URL } from "~/lib/site";
import {
  findSponsorCampaign,
  sponsorClickHref,
  type SponsorCampaign,
} from "~/lib/sponsor-campaign";
import { sponsorCreatives } from "~/lib/sponsor-creative";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { hasIndexedVideo } from "~/server/explainer/video-index";
import { errorText, logEvent } from "~/server/log";
import { readPublicDiagramStateForRequest } from "~/server/storage/public-diagram-state";
import { readWalkthrough } from "~/server/walkthrough/store";
import { getRepoPagePath } from "~/server/storage/repo-page-cache";

// The repository page as Markdown, for agents: the answer of the two
// llms.txt routes under /[username]/[repo]. It reads the same public artifact
// as the page; only public diagrams are ever read. Every request renders its
// own answer and nothing keeps it: agents ask for each repository about once,
// so stored copies were nearly all written to R2 and never read again. A new
// diagram or video therefore shows at once, with nothing to refresh.

// On every answer, since Next.js gives a dynamic route no Cache-Control of its
// own: without one a cache outside our control may keep a copy, and show one
// sponsor's line during another's booking.
const NOT_STORED = { "Cache-Control": "no-store" };

const OWNER = /^[a-z0-9_-]{1,39}$/i;
const REPO = /^(?!\.{1,2}$)[a-z0-9._-]{1,100}$/i;

/**
 * Whether the repository has a video. Asked directly: keeping this one
 * boolean in the data cache cost an R2 write each time, far more than the
 * state read it saved.
 */
async function hasVideo(owner: string, repo: string): Promise<boolean> {
  return isVideoExplainerEnabled() && (await hasIndexedVideo(owner, repo));
}

function markdownResponse(body: string, status: number, canonical: string) {
  return new Response(body, {
    status,
    headers: {
      ...NOT_STORED,
      "Content-Type": "text/markdown; charset=utf-8",
      // The HTML page is the one to index; this is its plain-text twin.
      Link: `<${canonical}>; rel="canonical"`,
      // The page URL answers Markdown or HTML by the Accept header.
      Vary: "Accept",
      // Google has the page itself, or is meant to have neither.
      ...(status === 200
        ? HIDDEN_FROM_GOOGLE_HEADER
        : { "X-Robots-Tag": "noindex" }),
    },
  });
}

const notFound = (message: string) =>
  new Response(`${message}\n`, {
    status: 404,
    headers: { ...NOT_STORED, "Content-Type": "text/plain; charset=utf-8" },
  });

/**
 * The sponsor line of a campaign booked with the Markdown placement, or
 * undefined for any other ID. The link is the site's own click-through, which
 * sends a click on a campaign that is not running to /advertise.
 */
function markdownSponsor(campaignId: string): MarkdownSponsor | undefined {
  const campaign: SponsorCampaign | undefined = findSponsorCampaign(campaignId);
  if (!campaign?.markdown) return undefined;
  const { name, message, action } =
    sponsorCreatives[campaign.id as keyof typeof sponsorCreatives];
  return {
    name,
    message,
    action,
    url: `${SITE_URL}${sponsorClickHref("markdown", campaign.id)}`,
  };
}

/**
 * `sponsorId` is the campaign the request was routed for (markdownRoute in
 * ~/lib/proxy-rules names it in the path); without one the answer carries no
 * sponsor line.
 */
export async function repositoryMarkdownResponse(params: {
  username: string;
  repo: string;
  sponsorId?: string;
}): Promise<Response> {
  const { username, repo, sponsorId } = params;
  if (!OWNER.test(username) || !REPO.test(repo)) {
    return notFound("Not a GitHub repository name.");
  }
  const sponsor = sponsorId === undefined ? null : markdownSponsor(sponsorId);
  if (sponsor === undefined) return notFound("Not found.");
  const owner = username.toLowerCase();
  const name = repo.toLowerCase();
  const canonical = `${SITE_URL}${getRepoPagePath(owner, name)}`;
  if (owner !== username || name !== repo) {
    return new Response(null, {
      status: 308,
      headers: { ...NOT_STORED, Location: `${canonical}.md` },
    });
  }

  const [{ state, failed }, video, { walkthrough }] = await Promise.all([
    readPublicDiagramStateForRequest(owner, name),
    hasVideo(owner, name).catch((error: unknown) => ({ error })),
    // A failed read is logged there; the answer goes out without it.
    readWalkthrough(owner, name),
  ]);
  if (failed) {
    return markdownResponse(
      `# ${owner}/${name} architecture\n\nGitDiagram could not read its stored diagram just now. Try again in a minute, or open ${canonical}.\n`,
      503,
      canonical,
    );
  }
  const readout = state ? diagramReadout(state, owner, name) : null;
  if (!state?.diagram || !readout) {
    return markdownResponse(
      missingDiagramMarkdown(owner, name),
      404,
      canonical,
    );
  }
  if (typeof video === "object") {
    // The answer goes out without the link; the next request asks again.
    logEvent("warn", "repository_markdown.video_lookup_failed", {
      repository: `${owner}/${name}`,
      error: errorText(video.error),
    });
  }
  // Spelled as GitHub does when the stored diagram knows (the addresses in
  // it stay lowercase).
  const shown = repositoryName(owner, name, state.githubName);
  return markdownResponse(
    repositoryMarkdown({
      owner: shown.owner,
      repo: shown.repo,
      diagram: state.diagram,
      readout,
      videoUrl: video === true ? `${canonical}/video` : null,
      sponsor,
      walkthrough,
    }),
    200,
    canonical,
  );
}
