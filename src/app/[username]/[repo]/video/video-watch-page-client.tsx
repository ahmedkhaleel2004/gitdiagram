"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { GitHubIcon } from "~/components/icons/github-icon";
import styles from "~/components/explainer/explainer-video.module.css";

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
          <div className={`${styles.player} ${styles.skeleton}`} />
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
export default function VideoWatchPageClient({
  username,
  repo,
}: {
  username: string;
  repo: string;
}) {
  return (
    <main className={styles.watch}>
      <div className={`e6-slab ${styles.watchSlab}`}>
        <div className={styles.watchInner}>
          <header className={styles.watchHead}>
            <div className={styles.watchCopy}>
              <h1 className={`e6-display ${styles.watchTitle}`}>
                <span>{username}/</span>
                {repo}
              </h1>
              <p className={styles.watchSub}>explained in about a minute</p>
            </div>
            <nav
              className={styles.watchLinks}
              aria-label="More about this repository"
            >
              <Link
                href={`/${username}/${repo}`}
                className={`e6-key ${styles.key}`}
              >
                Open the interactive diagram
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
              <a
                href={`https://github.com/${username}/${repo}`}
                target="_blank"
                rel="noopener noreferrer"
                className={`e6-key-quiet ${styles.key}`}
              >
                <GitHubIcon width={15} height={15} aria-hidden="true" />
                View on GitHub
              </a>
            </nav>
          </header>
          <ExplainerVideo username={username} repo={repo} />
        </div>
      </div>
    </main>
  );
}
