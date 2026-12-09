import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import {
  BROWSE_MANIFEST_ONLY_HEADER,
  BROWSE_NEEDS_FULL_INDEX_PATH,
} from "~/lib/cloudflare-edge";
import { getCachedBrowsePage } from "~/server/browse-index-cache";
import { BrowseCatalog } from "~/components/browse-catalog";
import { BrowseTabs } from "~/components/browse-tabs";
import { Skeleton } from "~/components/ui/skeleton";
import styles from "~/components/browse-catalog.module.css";
import {
  DEFAULT_BROWSE_SORT,
  normalizeBrowseQuery,
  type BrowseQuery,
} from "~/features/browse/catalog";

type BrowsePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const DESCRIPTION =
  "Browse every public repository with a diagram: well-known projects diagrammed lately first, or by stars or newest.";

/**
 * Plain pages of the default list (`?page=2`, by relevance) are their
 * own canonical; their Previous and Next are links. Searches, filters and
 * other sorts point at /browse. New diagrams reach search engines through
 * the sitemaps.
 */
export async function generateMetadata({
  searchParams,
}: BrowsePageProps): Promise<Metadata> {
  const params = await searchParams;
  const query = normalizeBrowseQuery({
    q: firstSearchParam(params.q),
    sort: firstSearchParam(params.sort),
    minStars: firstSearchParam(params.minStars),
    page: firstSearchParam(params.page),
  });
  const plainPage =
    !query.q && query.sort === DEFAULT_BROWSE_SORT && query.minStars === 0
      ? query.page
      : 1;
  return {
    title:
      plainPage > 1
        ? `Browse Diagrams, page ${plainPage} | GitDiagram`
        : "Browse Diagrams | GitDiagram",
    description: DESCRIPTION,
    alternates: {
      canonical: plainPage > 1 ? `/browse?page=${plainPage}` : "/browse",
    },
  };
}

export const dynamic = "force-dynamic";

// The guide and comparison pages, reached from here and nowhere else in the
// site's chrome (one quiet line under the catalog).
const GUIDES: ReadonlyArray<readonly [string, string]> = [
  ["/visualize-codebase", "How to visualize a codebase"],
  ["/compare/deepwiki", "GitDiagram vs DeepWiki"],
  ["/compare/sourcegraph", "vs Sourcegraph"],
  ["/compare/mermaid", "vs Mermaid"],
  ["/best-codebase-visualization-tools", "all comparisons"],
  ["/architecture-examples", "architecture examples"],
];

function firstSearchParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function BrowseCatalogStreamingFallback() {
  return (
    <div aria-busy="true" aria-live="polite">
      <div className={styles.controls}>
        <Skeleton className={`${styles.search} ${styles.controlsSkeleton}`} />
        <Skeleton className={styles.controlsSkeleton} />
        <Skeleton className={styles.controlsSkeleton} />
      </div>
      <div className={styles.count}>
        <Skeleton className={styles.switchSkeleton} />
        <Skeleton className={styles.skeletonWhen} />
      </div>
      <div className={`e6-pocket ${styles.tray} ${styles.fallbackRows}`}>
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className={styles.fallbackRow} />
        ))}
      </div>
    </div>
  );
}

async function BrowseCatalogWithInitialData({
  initialQuery,
}: {
  initialQuery: BrowseQuery;
}) {
  // Nobody picked an order: Relevance (`normalizeBrowseQuery`).
  const initialResult = await getCachedBrowsePage(initialQuery).catch(
    () => null,
  );

  return (
    <BrowseCatalog
      initialQuery={initialQuery}
      initialResult={initialResult ?? undefined}
    />
  );
}

export default async function BrowsePage({ searchParams }: BrowsePageProps) {
  const [params, requestHeaders] = await Promise.all([searchParams, headers()]);
  const initialQuery: BrowseQuery = {
    q: firstSearchParam(params.q),
    sort: firstSearchParam(params.sort),
    minStars: firstSearchParam(params.minStars),
    page: firstSearchParam(params.page),
  };
  const manifestOnly = requestHeaders.get(BROWSE_MANIFEST_ONLY_HEADER) === "1";
  let manifestResult = null;
  if (manifestOnly) {
    manifestResult = await getCachedBrowsePage(initialQuery, {
      manifestOnly: true,
    }).catch(() => null);
    if (!manifestResult) {
      redirect(BROWSE_NEEDS_FULL_INDEX_PATH);
    }
  }
  return (
    <main className={styles.stage}>
      <div className={`e6-slab ${styles.slab}`}>
        <div className={styles.inner}>
          <section className={styles.head}>
            <BrowseTabs active="diagrams" />
            <div className={styles.headCopy}>
              <h1 className={`e6-display ${styles.title}`}>Browse diagrams</h1>
              <p className={styles.lede}>
                Explore public repositories, one diagram at a time.
              </p>
            </div>
          </section>

          {manifestResult ? (
            <BrowseCatalog
              initialQuery={initialQuery}
              initialResult={manifestResult}
            />
          ) : (
            <Suspense fallback={<BrowseCatalogStreamingFallback />}>
              <BrowseCatalogWithInitialData initialQuery={initialQuery} />
            </Suspense>
          )}

          <p className={styles.guides}>
            Guides:{" "}
            {GUIDES.map(([href, label], index) => (
              <span key={href}>
                {index > 0 && <span className={styles.guideDot}>·</span>}
                <Link href={href} className="e6-link">
                  {label}
                </Link>
              </span>
            ))}
          </p>
        </div>
      </div>
    </main>
  );
}
