import type { MetadataRoute } from "next";
import { unstable_cache } from "next/cache";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import {
  getCachedBrowseIndex,
  getCachedBrowseIndexTotal,
} from "~/server/browse-index-cache";
import type { BrowseIndexEntry } from "~/features/browse/catalog";
import {
  browseIndexListing,
  type BrowseIndexListing,
} from "~/features/browse/compact-index";
import {
  COMPARE_CHECKED,
  COMPARE_PAGES,
  ROUNDUP_PATH,
  comparePath,
} from "~/features/compare/content";
import {
  REPORT_PATH,
  REPORT_PUBLISHED,
} from "~/features/architecture-report/content";
import { POPULAR, POPULAR_PATH } from "~/features/popular-repos/content";
import {
  GOOGLE_MIN_STARS,
  GOOGLE_RULE_SINCE,
  isGoogleRepository,
  STRUCTURED_SINCE,
} from "~/features/seo/google-index";
import {
  isReviewedDiagram,
  REVIEWED_DIAGRAMS,
  REVIEWED_SINCE,
} from "~/features/seo/reviewed-diagrams";
import { GUIDE_UPDATED } from "~/features/guide/content";
import {
  SITUATIONS_CHECKED,
  SITUATION_PAGES,
  situationPath,
} from "~/features/situations/content";
import { HUBS_PATH, hubPath } from "~/features/architecture-hubs/hubs";
import { readArchitectureHubs } from "~/server/storage/architecture-hubs-read";
import { isNoindexRepository } from "~/lib/noindex-repos";
import { SITE_URL } from "~/lib/site";
import {
  getSitemapCount,
  mostStarredEntries,
  SITEMAP_PAGE_SIZE,
} from "~/lib/sitemaps";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { listVideoCards } from "~/server/explainer/catalog";
import { errorText, logEvent } from "~/server/log";

/**
 * A failed read throws, so a refresh keeps the last good sitemap instead of
 * replacing it with one whose pages are missing. Only a build, which may have
 * no storage to read, goes on without them (null).
 */
async function readForSitemap<T>(
  source: string,
  read: Promise<T>,
): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    const building = process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD;
    logEvent(
      building ? "warn" : "error",
      building ? "sitemap.build_fallback" : "sitemap.read_failed",
      { source, error: errorText(error) },
    );
    if (!building) throw error;
    return null;
  }
}

// Watch pages render their video client-side, so the sitemap is how search
// engines find them. The list is small and changes slowly.
const MAX_VIDEO_ROUTES = 5_000;
const getVideoRoutes = unstable_cache(
  async (): Promise<MetadataRoute.Sitemap> => {
    if (!isVideoExplainerEnabled()) return [];
    const videos = await listVideoCards();
    return videos
      .filter((video) => !isNoindexRepository(video.owner, video.repo))
      .slice(0, MAX_VIDEO_ROUTES)
      .map((video) => ({
        url: `${SITE_URL}/${video.owner.toLowerCase()}/${video.repo.toLowerCase()}/video`,
        lastModified:
          isGoogleRepository(video.repo, video.stars) ||
          Date.parse(video.createdAt) > GOOGLE_RULE_SINCE.getTime()
            ? video.createdAt
            : GOOGLE_RULE_SINCE,
        changeFrequency: "monthly" as const,
        priority: 0.6,
      }));
  },
  ["sitemap-video-routes"],
  { revalidate: 3600 },
);

// The architecture hubs and every one of their pages (a few hundred URLs, from
// one small cached object).
async function getHubRoutes(): Promise<MetadataRoute.Sitemap> {
  const index = await readForSitemap("hubs", readArchitectureHubs());
  if (!index?.hubs.length) return [];
  const lastModified = new Date(index.updatedAt);
  return [
    {
      url: `${SITE_URL}${HUBS_PATH}`,
      lastModified,
      changeFrequency: "weekly" as const,
      priority: 0.7,
    },
    ...index.hubs.flatMap((hub) =>
      Array.from({ length: hub.pages }, (_, page) => ({
        url: `${SITE_URL}${hubPath(hub.slug, page + 1)}`,
        lastModified,
        changeFrequency: "weekly" as const,
        priority: page === 0 ? 0.7 : 0.4,
      })),
    ),
  ];
}

function toValidDate(value: string): Date | null {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function getLatestBrowseUpdate(index: BrowseIndexListing): Date {
  for (let position = 0; position < index.count; position++) {
    const timestamp = index.timestampAt(position);
    if (Number.isFinite(timestamp)) {
      return new Date(timestamp);
    }
  }

  return new Date();
}

function getStaticRoutes(latestBrowseUpdate: Date): MetadataRoute.Sitemap {
  return [
    {
      url: SITE_URL,
      lastModified: latestBrowseUpdate,
      changeFrequency: "daily",
      priority: 1,
    },
    {
      url: `${SITE_URL}/browse`,
      lastModified: latestBrowseUpdate,
      changeFrequency: "daily",
      priority: 0.8,
    },
    ...(isVideoExplainerEnabled()
      ? [
          {
            url: `${SITE_URL}/videos`,
            lastModified: latestBrowseUpdate,
            changeFrequency: "daily" as const,
            priority: 0.8,
          },
          {
            url: `${SITE_URL}/reels`,
            lastModified: latestBrowseUpdate,
            changeFrequency: "daily" as const,
            priority: 0.6,
          },
        ]
      : []),
    {
      url: `${SITE_URL}/visualize-codebase`,
      lastModified: new Date(GUIDE_UPDATED),
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}${ROUNDUP_PATH}`,
      lastModified: new Date(COMPARE_CHECKED),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    ...COMPARE_PAGES.map((page) => ({
      url: `${SITE_URL}${comparePath(page.slug)}`,
      lastModified: new Date(COMPARE_CHECKED),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
    ...SITUATION_PAGES.map((page) => ({
      url: `${SITE_URL}${situationPath(page.slug)}`,
      lastModified: new Date(SITUATIONS_CHECKED),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
    {
      url: `${SITE_URL}${REPORT_PATH}`,
      lastModified: new Date(REPORT_PUBLISHED),
      changeFrequency: "yearly",
      priority: 0.7,
    },
    {
      url: `${SITE_URL}${POPULAR_PATH}`,
      lastModified: new Date(POPULAR.checked),
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${SITE_URL}/advertise`,
      lastModified: new Date("2026-09-19"),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${SITE_URL}/about`,
      lastModified: new Date("2026-12-03"),
      changeFrequency: "monthly",
      priority: 0.5,
    },
  ];
}

// Only a count is needed here, and robots.txt calls this on the placed
// server, which must never hold the whole JSON index (the 128 MB rule in
// docs/operations/agent-guide.md).
export async function generateSitemaps() {
  const browseTotal = await readForSitemap(
    "browse total",
    getCachedBrowseIndexTotal(),
  );
  const videoRoutes = (await readForSitemap("videos", getVideoRoutes())) ?? [];
  const hubRoutes = await getHubRoutes();
  const sitemapCount = getSitemapCount(
    (browseTotal ?? 0) + videoRoutes.length + hubRoutes.length,
    getStaticRoutes(new Date()).length,
  );

  return Array.from({ length: sitemapCount }, (_, id) => ({ id }));
}

export default async function sitemap(props: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const id = Number.parseInt(await props.id, 10);
  const sitemapId = Number.isFinite(id) && id >= 0 ? id : 0;
  // The index a name at a time: in columns it is never all made into
  // entries (they took ~60 MB at 300k).
  const browseIndex = browseIndexListing(
    (await readForSitemap("browse index", getCachedBrowseIndex())) ?? [],
  );
  const latestBrowseUpdate = getLatestBrowseUpdate(browseIndex);
  const repoRoute = (entry: BrowseIndexEntry, priority: number) => {
    const madeAt = toValidDate(entry.lastSuccessfulAt);
    const since = isReviewedDiagram(entry.username, entry.repo)
      ? REVIEWED_SINCE
      : GOOGLE_RULE_SINCE;
    return {
      url: `${SITE_URL}/${entry.username}/${entry.repo}`.toLowerCase(),
      lastModified: madeAt && madeAt > since ? madeAt : since,
      changeFrequency: "monthly" as const,
      priority,
    };
  };

  // The order of every listed page across all shards: the fixed routes, the
  // repositories Google may show (most stars first), the video watch pages and
  // hubs, then every other repository in the index's order. Each shard is one
  // slice of it. The others stay listed for Bing, and so that Google fetches
  // them again and finds they are not for it (google-index.ts).
  // Owners' opt-outs (src/lib/noindex-repos.ts) are noindex, so never listed.
  const listed = (entry: Pick<BrowseIndexEntry, "username" | "repo">) =>
    !isNoindexRepository(entry.username, entry.repo);
  const shown = mostStarredEntries(
    browseIndex
      .entriesWithStars(GOOGLE_MIN_STARS, REVIEWED_DIAGRAMS)
      .filter(
        (entry) =>
          !entry.renamed &&
          (isGoogleRepository(entry.repo, entry.stargazerCount) ||
            isReviewedDiagram(entry.username, entry.repo)) &&
          Date.parse(entry.lastSuccessfulAt) >= STRUCTURED_SINCE,
      ),
  );
  const shownKeys = new Set(
    shown.map((entry) => `${entry.username}/${entry.repo}`),
  );
  const head: MetadataRoute.Sitemap = [
    ...getStaticRoutes(latestBrowseUpdate),
    ...shown.filter(listed).map((entry) => repoRoute(entry, 0.7)),
    ...((await readForSitemap("videos", getVideoRoutes())) ?? []),
    ...(await getHubRoutes()),
  ];
  const start = sitemapId * SITEMAP_PAGE_SIZE;
  const end = start + SITEMAP_PAGE_SIZE;
  const routes = head.slice(start, end);
  if (routes.length < SITEMAP_PAGE_SIZE) {
    // Walk the rest of the index only as far as this shard reaches.
    let position = head.length;
    for (let index = 0; index < browseIndex.count; index++) {
      const name = browseIndex.nameAt(index);
      if (shownKeys.has(`${name.username}/${name.repo}`)) continue;
      if (!listed(name)) continue;
      if (position >= end) break;
      if (position >= start) {
        routes.push(repoRoute(browseIndex.entryAt(index), 0.5));
      }
      position += 1;
    }
  }
  return routes;
}
