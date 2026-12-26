import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { notFound } from "next/navigation";
import styles from "~/components/browse-catalog.module.css";
import { BrowseTabs } from "~/components/browse-tabs";
import { VideoCatalog } from "~/components/explainer/video-catalog";
import { DEFAULT_BROWSE_SORT } from "~/features/browse/catalog";
import {
  VIDEO_PAGE_SIZE,
  type VideoPage,
} from "~/features/explainer/catalog-types";
import { videoPageMetadata } from "~/features/guide/article-metadata";
import { getFirstVideoPage } from "~/server/explainer/catalog";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { errorText, logEvent } from "~/server/log";

export const metadata = videoPageMetadata({
  path: "/videos",
  title: "Watch Repos Explained in a Minute | GitDiagram",
  description:
    "Narrated one-minute video tours of GitHub repositories: what each project does, how its parts fit together, and a few of the decisions inside.",
});

// The catalog is cached for five minutes; new videos appear within that.
export const revalidate = 300;

/**
 * The gallery's first page. A failed read throws, so a revalidation keeps
 * serving the last good page (and error.tsx covers a first render) rather
 * than caching an empty gallery. Only a build, which must not fail over a
 * brief storage error, falls back to an empty one.
 */
async function firstPage(): Promise<VideoPage> {
  try {
    return await getFirstVideoPage();
  } catch (error) {
    if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) throw error;
    logEvent("warn", "video.catalog_build_fallback", {
      error: errorText(error),
    });
    return {
      cards: [],
      total: 0,
      page: 1,
      pageSize: VIDEO_PAGE_SIZE,
      totalPages: 1,
      sort: DEFAULT_BROWSE_SORT,
      q: "",
      minStars: 0,
    };
  }
}

export default async function VideosIndexPage() {
  if (!isVideoExplainerEnabled()) notFound();
  const initial = await firstPage();
  return (
    <main className={styles.stage}>
      <div className={`e6-slab ${styles.slab}`}>
        <div className={styles.inner}>
          <section className={`${styles.head} ${styles.videoHead}`}>
            <BrowseTabs active="videos" />
            <div className={styles.headCopy}>
              <h1 className={`e6-display ${styles.title}`}>
                Repos, explained in a minute
              </h1>
              <p className={styles.lede}>
                Narrated one-minute tours: what a project does, how its parts
                fit together, and a few of the decisions inside.
              </p>
            </div>
          </section>
          <VideoCatalog initial={initial} />
        </div>
      </div>
    </main>
  );
}
