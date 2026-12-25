"use client";

import dynamic from "next/dynamic";
import { IntentLink } from "~/components/intent-link";
import type { CSSProperties } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { GitHubIcon } from "~/components/icons/github-icon";
import styles from "~/components/explainer/explainer-video.module.css";
import type { ExplainerVideoExtras } from "~/components/explainer/explainer-video";
import { preloadVideo } from "~/components/explainer/preload-video";
import { PlayerSkeleton } from "~/components/explainer/player-skeleton";
import { MoreVideos } from "~/components/explainer/more-videos";
import { VideoChapters } from "~/components/explainer/video-chapters";
import type { VideoArtifact } from "~/features/explainer/types";
import type { RepositoryName } from "~/lib/repository-name";
import { cardOf } from "~/features/explainer/video-names";

const ExplainerVideo = dynamic(
  () =>
    import("~/components/explainer/explainer-video").then(
      (module) => module.ExplainerVideo,
    ),
  {
    ssr: false,
    loading: () => (
      <div className={styles.panel}>
        <div className={styles.shell}>
          <PlayerSkeleton />
        </div>
      </div>
    ),
  },
);

/**
 * The shareable page for a repository's video: the player, the ways to pass it
 * on, and the way into the full interactive diagram. It never starts a diagram
 * run, so shared links stay fast and cheap.
 */
/** The way into the diagram (the one primary key) and GitHub beside it. */
function WaysOnward({
  username,
  repo,
  className,
}: {
  username: string;
  repo: string;
  className: string;
}) {
  return (
    <nav className={className} aria-label="More about this repository">
      <IntentLink
        href={`/${username}/${repo}`}
        className={`e6-key ${styles.key}`}
      >
        Open the interactive diagram
        <ArrowRight size={15} aria-hidden="true" />
      </IntentLink>
      <a
        href={`https://github.com/${username}/${repo}`}
        target="_blank"
        rel="noopener noreferrer"
        className={`e6-key-quiet ${styles.key} ${styles.githubKey}`}
        aria-label={`${username}/${repo} on GitHub`}
        title="View on GitHub"
      >
        <GitHubIcon width={16} height={16} aria-hidden="true" />
        <span className={styles.githubWord}>GitHub</span>
      </a>
    </nav>
  );
}

/** Under the film on its own page: its scenes, then more videos. */
function WatchExtras({ video, onTime, playFrom }: ExplainerVideoExtras) {
  return (
    <>
      <VideoChapters video={video} onTime={onTime} playFrom={playFrom} />
      <MoreVideos current={cardOf(video)} />
    </>
  );
}

/**
 * The shareable page for a repository's video: the player, the ways to pass it
 * on, and the way into the full interactive diagram. It never starts a diagram
 * run, so shared links stay fast and cheap.
 */
export default function VideoWatchPageClient({
  username,
  repo,
  name = { owner: username, repo },
  initialVideo = null,
}: {
  username: string;
  repo: string;
  /** The repository as GitHub spells it, for the heading. */
  name?: RepositoryName;
  initialVideo?: VideoArtifact | null;
}) {
  // Include the hints in the initial HTML, before the player code arrives.
  if (initialVideo) preloadVideo(initialVideo);
  return (
    <main className={styles.watch}>
      <div className={`e6-slab ${styles.watchSlab}`}>
        <div className={styles.watchInner}>
          <IntentLink href="/videos" className={styles.watchBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            All videos
          </IntentLink>
          <header className={styles.watchHead}>
            <div className={styles.watchCopy}>
              {/* The name breaks only after the slash; a part too long for
                  the line shrinks the whole title (--chars, in CSS). */}
              <div
                className={styles.watchTitleBox}
                style={
                  {
                    "--chars": Math.max(
                      name.owner.length + 1,
                      name.repo.length,
                    ),
                  } as CSSProperties
                }
              >
                <h1 className={`e6-display ${styles.watchTitle}`}>
                  <IntentLink
                    href={`/${username}/${repo}`}
                    className={styles.watchTitleLink}
                  >
                    <span className={styles.watchTitleOwner}>{name.owner}</span>
                    <span className={styles.watchTitleSlash}>/</span>
                    <wbr />
                    <span className={styles.watchTitleName}>{name.repo}</span>
                  </IntentLink>
                </h1>
              </div>
              <p className={styles.watchSub}>explained in about a minute</p>
            </div>
            {/* Wide screens: beside the title. Phones: under the player. */}
            <WaysOnward
              username={username}
              repo={repo}
              className={`${styles.watchLinks} ${styles.watchLinksWide}`}
            />
          </header>
          <ExplainerVideo
            username={username}
            repo={repo}
            initialVideo={initialVideo}
            extras={WatchExtras}
            afterPlayer={
              <WaysOnward
                username={username}
                repo={repo}
                className={`${styles.watchLinks} ${styles.watchLinksPhone}`}
              />
            }
          />
        </div>
      </div>
    </main>
  );
}
