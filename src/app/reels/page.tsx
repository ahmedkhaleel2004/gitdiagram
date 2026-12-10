import type { Metadata, Viewport } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { notFound } from "next/navigation";
import { ReelsFeed } from "~/components/explainer/reels/reels-feed";
import { openingOrder, reelKey, reelsRound } from "~/features/explainer/reels";
import {
  VIDEO_PAGE_SIZE,
  type VideoPage,
} from "~/features/explainer/catalog-types";
import type { VideoArtifact } from "~/features/explainer/types";
import { SITE_URL } from "~/lib/site";
import { getVideoPage } from "~/server/explainer/catalog";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import {
  publicVideoArtifact,
  readVideoArtifact,
} from "~/server/explainer/store";
import { errorText, logEvent } from "~/server/log";

const title = "GitHub Reels | GitDiagram";
const description =
  "Swipe through one-minute video tours of GitHub's biggest repositories.";

const image = (path: string) => ({
  url: path,
  width: 1200,
  height: 630,
  alt: "GitDiagram",
});

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/reels" },
  openGraph: {
    type: "website",
    locale: "en_US",
    url: `${SITE_URL}/reels`,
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

// The feed reaches under the notch and the home bar; its own layout keeps
// its text and buttons clear of them.
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: "#f3e9fe",
};

// A fresh draw of the opening every fifteen minutes (`reelsRound`), seen
// within five.
export const revalidate = 300;

// The opening is drawn from this many pages of the most-starred videos, and
// the newest well-known ones (`FRESH_PAGES` pages of the newest, from
// `FRESH_MIN_STARS` stars).
const OPENING_PAGES = 4;
const FRESH_PAGES = 2;
const FRESH_MIN_STARS = 1_000;

/**
 * The feed's opening: the first `OPENING_PAGES` pages of the most-starred
 * videos and the newest well-known ones; the feed asks for the page after
 * them next. As on /videos, a failed read throws (so the last good feed keeps
 * being served) except during a build, which gets an empty feed rather than
 * failing over a brief storage error.
 */
async function firstPage(): Promise<VideoPage> {
  try {
    const starred = await Promise.all(
      Array.from({ length: OPENING_PAGES }, (_, index) =>
        getVideoPage({ sort: "stars_desc", page: index + 1 }),
      ),
    );
    const fresh = await Promise.all(
      Array.from({ length: FRESH_PAGES }, (_, index) =>
        getVideoPage({ sort: "recent_desc", page: index + 1 }),
      ),
    );
    const last = starred.at(-1)!;
    return {
      ...last,
      // Pages past the end repeat the last one; `newCards` drops repeats.
      page: Math.min(OPENING_PAGES, last.totalPages),
      cards: [
        ...starred.flatMap((page) => page.cards),
        ...fresh
          .flatMap((page) => page.cards)
          .filter((card) => card.stars >= FRESH_MIN_STARS),
      ],
    };
  } catch (error) {
    if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) throw error;
    logEvent("warn", "video.reels_build_fallback", {
      error: errorText(error),
    });
    return {
      cards: [],
      total: 0,
      page: 1,
      pageSize: VIDEO_PAGE_SIZE,
      totalPages: 1,
      sort: "stars_desc",
      q: "",
      minStars: 0,
    };
  }
}

export default async function ReelsPage() {
  if (!isVideoExplainerEnabled()) notFound();
  const page = await firstPage();
  const cards = openingOrder(page.cards, reelsRound());
  const firstCard = cards[0];
  let initialVideos: Record<string, VideoArtifact> | undefined;
  if (firstCard && process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) {
    // A failed read leaves the first reel to the feed's own lookup.
    const firstArtifact = await readVideoArtifact(
      firstCard.owner,
      firstCard.repo,
    ).catch((error: unknown) => {
      logEvent("warn", "video.reels_first_read_failed", {
        owner: firstCard.owner,
        repo: firstCard.repo,
        error: errorText(error),
      });
      return null;
    });
    if (firstArtifact) {
      initialVideos = {
        [reelKey(firstCard)]: publicVideoArtifact(firstArtifact),
      };
    }
  }
  return (
    <ReelsFeed initial={{ ...page, cards }} initialVideos={initialVideos} />
  );
}
