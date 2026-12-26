import { cache } from "react";
import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { notFound, permanentRedirect } from "next/navigation";
import { JsonLd } from "~/components/json-ld";
import { videoFileUrl, watchPath } from "~/features/explainer/file-url";
import {
  HIDDEN_FROM_GOOGLE,
  isGoogleRepository,
} from "~/features/seo/google-index";
import { isRenamedRepository } from "~/features/seo/renamed-repos";
import { isNoindexRepository } from "~/lib/noindex-repos";
import { repositoryName, type RepositoryName } from "~/lib/repository-name";
import { PUBLISHER, SITE_URL } from "~/lib/site";
import { videoSummaryTag } from "~/server/explainer/cache";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { errorText, logEvent } from "~/server/log";
import {
  keepOnlyBriefly,
  readPublicDiagramState,
} from "~/server/storage/public-diagram-state";
import {
  hasRender,
  publicVideoArtifact,
  readVideoArtifact,
  renderStamp,
} from "~/server/explainer/store";
import VideoWatchPageClient from "./video-watch-page-client";

type VideoWatchPageProps = {
  params: Promise<{ username: string; repo: string }>;
};

// Whatever changes what this page shows refreshes it at once: a new or
// regenerated video, its poster and its landscape MP4 (refreshVideoPages), and
// a new diagram, which spells the name (refreshDiagramPagesHere). This interval
// is only the fallback refresh.
export const revalidate = 21600;

export function generateStaticParams() {
  return [];
}

/** What the page and its link preview need to know about a repo's video. */
function getVideoSummary(username: string, repo: string) {
  return unstable_cache(
    async () => {
      const video = await readVideoArtifact(username, repo);
      if (!video) return null;
      const [poster, mp4] = await Promise.all([
        // When the poster was made (or null): its URL carries it, so a
        // remade poster is not hidden behind the old one's cache.
        renderStamp(video, "poster.jpg"),
        hasRender(video, "landscape.mp4"),
      ]);
      return {
        createdAt: video.createdAt,
        owner: video.meta.owner,
        repo: video.meta.repo,
        // The opening lines say what the project is; they make the description.
        opening: video.plan.beats
          .slice(0, 2)
          .map((beat) => beat.narration)
          .join(" "),
        // The whole narration, for VideoObject.transcript: the player draws
        // the film in the browser, so this is the watch page's text for
        // search engines and agents.
        transcript: video.plan.beats
          .map((beat) => beat.narration)
          .join(" ")
          .trim(),
        seconds: Math.round(video.timing.DURATION),
        poster,
        mp4,
        // Stripped of cost fields via publicVideoArtifact; avoids a client
        // /api/video waterfall before the watch page player can start loading.
        artifact: publicVideoArtifact(video),
      };
    },
    ["explainer-video-summary-v2", username.toLowerCase(), repo.toLowerCase()],
    { revalidate, tags: [videoSummaryTag(username, repo)] },
  )();
}

type VideoSummary = NonNullable<Awaited<ReturnType<typeof getVideoSummary>>>;

interface VideoSummaryRead {
  /** The stored video, or null when there is none (or the read failed). */
  summary: VideoSummary | null;
  /** The read failed: nothing is known about the repository's video. */
  failed: boolean;
}

/**
 * Metadata and the page share one lookup, including on a cold cache. A failed
 * read is not "no video": a waiting visitor gets the page without one (the
 * player then looks the video up itself), kept for a minute only; remaking the
 * page in the background it throws, which keeps the good page there is.
 */
const readSummary = cache(
  async (username: string, repo: string): Promise<VideoSummaryRead> => {
    if (!isVideoExplainerEnabled()) return { summary: null, failed: false };
    try {
      return { summary: await getVideoSummary(username, repo), failed: false };
    } catch (error) {
      logEvent("error", "video_page.summary_failed", {
        repository: `${username}/${repo}`,
        error: errorText(error),
      });
      await keepOnlyBriefly(error);
      return { summary: null, failed: true };
    }
  },
);

/**
 * The repository as GitHub spells it, from its stored diagram (the same
 * read the repository page makes); the names given when it has none.
 */
async function readName(
  username: string,
  repo: string,
): Promise<RepositoryName> {
  const { state } = await readPublicDiagramState(username, repo);
  return repositoryName(username, repo, state?.githubName);
}

/** Whether Google leaves the video out: it follows its repository's page. */
async function isHiddenFromGoogle(
  username: string,
  repo: string,
): Promise<boolean> {
  const { state, failed } = await readPublicDiagramState(username, repo);
  return (
    !failed &&
    (!isGoogleRepository(repo, state?.stargazerCount) ||
      isRenamedRepository(username, repo))
  );
}

/** Absolute URLs of a video's stored poster and MP4 (null when not made yet). */
function summaryFiles(summary: VideoSummary) {
  const version = {
    owner: summary.owner,
    repo: summary.repo,
    createdAt: summary.createdAt,
    posterAt: summary.poster,
  };
  return {
    poster: summary.poster ? videoFileUrl(version, "poster", SITE_URL) : null,
    mp4: summary.mp4 ? videoFileUrl(version, "landscape", SITE_URL) : null,
  };
}

export async function generateMetadata({
  params,
}: VideoWatchPageProps): Promise<Metadata> {
  const { username, repo } = await params;
  const path = watchPath(username, repo);
  const [{ summary, failed }, name, hidden] = await Promise.all([
    readSummary(username, repo),
    readName(username, repo),
    isHiddenFromGoogle(username, repo),
  ]);
  const shown = `${name.owner}/${name.repo}`;
  const fallbackImage = {
    url: `${SITE_URL}/${username.toLowerCase()}/${repo.toLowerCase()}/opengraph-image`,
    width: 1200,
    height: 630,
    alt: "GitDiagram repository preview",
  };

  // No video yet: nothing to preview or index until one is made. (A failed
  // read says nothing, so it never takes a page out of the index.)
  if (!summary) {
    const title = `Video tour of ${shown} | GitDiagram`;
    const description = `Watch or make a one-minute video tour of ${shown} on GitDiagram.`;
    return {
      title,
      description,
      alternates: { canonical: path },
      ...(!failed || isNoindexRepository(username, repo)
        ? { robots: { index: false, follow: true } }
        : {}),
      openGraph: {
        title,
        description,
        url: `${SITE_URL}${path}`,
        siteName: "GitDiagram",
        type: "website",
        images: [fallbackImage],
      },
      twitter: {
        card: "summary_large_image",
        title,
        description,
        creator: "@ahmedkhaleel2004",
        images: [fallbackImage],
      },
    };
  }

  const title = `Watch ${shown}, explained in a minute | GitDiagram`;
  const description =
    summary.opening ||
    `A narrated one-minute video tour of ${shown}: what it does and how it works.`;
  const files = summaryFiles(summary);
  const image = files.poster
    ? {
        url: files.poster,
        width: 1200,
        height: 675,
        alt: `${shown} video tour`,
      }
    : fallbackImage;

  return {
    title,
    description,
    alternates: { canonical: path },
    ...(isNoindexRepository(username, repo)
      ? { robots: { index: false, follow: true } }
      : hidden
        ? { robots: HIDDEN_FROM_GOOGLE }
        : {}),
    openGraph: {
      title,
      description,
      url: `${SITE_URL}${path}`,
      siteName: "GitDiagram",
      type: "video.other",
      images: [image],
      ...(files.mp4
        ? {
            videos: [
              {
                url: files.mp4,
                type: "video/mp4",
                width: 1280,
                height: 720,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      creator: "@ahmedkhaleel2004",
      images: [image],
    },
  };
}

/** schema.org VideoObject for a stored video, so search can list it as one. */
function videoJsonLd(
  username: string,
  repo: string,
  name: RepositoryName,
  summary: VideoSummary,
) {
  const files = summaryFiles(summary);
  const shown = `${name.owner}/${name.repo}`;
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: `${shown}, explained in a minute`,
    description:
      summary.opening || `A narrated one-minute video tour of ${shown}.`,
    thumbnailUrl: [
      files.poster ??
        `${SITE_URL}/${username.toLowerCase()}/${repo.toLowerCase()}/opengraph-image`,
    ],
    uploadDate: summary.createdAt,
    url: `${SITE_URL}${watchPath(username, repo)}`,
    about: {
      "@type": "SoftwareSourceCode",
      name: shown,
      codeRepository: `https://github.com/${shown}`,
    },
    publisher: PUBLISHER,
    transcript: summary.transcript,
    duration: `PT${summary.seconds}S`,
    ...(files.mp4 ? { contentUrl: files.mp4 } : {}),
  };
}

export default async function VideoWatchPage({ params }: VideoWatchPageProps) {
  if (!isVideoExplainerEnabled()) notFound();
  const { username, repo } = await params;
  if (username !== username.toLowerCase() || repo !== repo.toLowerCase())
    permanentRedirect(watchPath(username, repo));
  const [{ summary }, name] = await Promise.all([
    readSummary(username, repo),
    readName(username, repo),
  ]);
  return (
    <>
      {summary && <JsonLd data={videoJsonLd(username, repo, name, summary)} />}
      <VideoWatchPageClient
        username={username}
        repo={repo}
        name={name}
        initialVideo={summary?.artifact ?? null}
      />
    </>
  );
}
