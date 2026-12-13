import type { Metadata } from "next";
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
import { SITE_URL } from "~/lib/site";
import { getFirstVideoPage } from "~/server/explainer/catalog";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { errorText, logEvent } from "~/server/log";

const title = "Watch Repos Explained in a Minute | GitDiagram";
const description =
  "Narrated one-minute video tours of GitHub repositories: what each project does, how its parts fit together, and a few of the decisions inside.";

// The site's own preview images (app/opengraph-image.png and
// app/twitter-image.png): setting openGraph here would otherwise drop them.
const image = (path: string) => ({
  url: path,
  width: 1200,
  height: 630,
  alt: "GitDiagram",
});

// Its own link preview, so a shared /videos link does not read as the homepage.
export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/videos" },
  openGraph: {
    type: "website",
    locale: "en_US",
    url: `${SITE_URL}/videos`,
    title,
    description,
    siteName: "GitDiagram",
    images: [image("/opengraph-image.png")],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    creator: "@ahmedkhaleel2004",
    images: [image("/twitter-image.png")],
  },
};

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
