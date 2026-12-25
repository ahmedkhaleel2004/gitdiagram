import type { Metadata } from "next";
import Link from "next/link";
import { Editorial, EditorialHead, editorial } from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import { SHARE_IMAGE } from "~/features/guide/article-metadata";
import {
  POPULAR,
  POPULAR_DESCRIPTION,
  POPULAR_META_TITLE,
  POPULAR_PATH,
  POPULAR_TITLE,
  POPULAR_URL,
  formatStars,
  popularIntro,
  repositoryPath,
} from "~/features/popular-repos/content";
import { SITE_URL } from "~/lib/site";

// A crawlable index of the diagrams of the most-starred GitHub repositories.
// Standalone: reached from search, the sitemap, /llms.txt and the data report.

export const metadata: Metadata = {
  title: POPULAR_META_TITLE,
  description: POPULAR_DESCRIPTION,
  alternates: {
    canonical: POPULAR_PATH,
    types: { "text/markdown": `${POPULAR_PATH}.md` },
  },
  openGraph: {
    title: POPULAR_TITLE,
    description: POPULAR_DESCRIPTION,
    url: POPULAR_URL,
    siteName: "GitDiagram",
    type: "website",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: POPULAR_TITLE,
    description: POPULAR_DESCRIPTION,
    images: [SHARE_IMAGE.url],
  },
};

function popularJsonLd() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${POPULAR_URL}#page`,
        name: POPULAR_TITLE,
        description: POPULAR_DESCRIPTION,
        url: POPULAR_URL,
        inLanguage: "en",
        dateModified: POPULAR.checked,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        mainEntity: { "@id": `${POPULAR_URL}#list` },
      },
      {
        "@type": "ItemList",
        "@id": `${POPULAR_URL}#list`,
        name: POPULAR_TITLE,
        itemListOrder: "https://schema.org/ItemListOrderDescending",
        numberOfItems: POPULAR.entries.length,
        // The first hundred: enough to say what the list is without
        // doubling the page's size.
        itemListElement: POPULAR.entries.slice(0, 100).map((entry, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: `${entry.repository} architecture diagram`,
          url: `${SITE_URL}${repositoryPath(entry.repository)}`,
        })),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "GitDiagram",
            item: SITE_URL,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: "Most-starred repositories",
            item: POPULAR_URL,
          },
        ],
      },
    ],
  };
}

export default function MostStarredRepositoriesPage() {
  return (
    <Editorial width="wide">
      <JsonLd data={popularJsonLd()} />
      <article>
        <EditorialHead
          kicker="Most-starred"
          title={POPULAR_TITLE}
          lede={popularIntro()}
        />
        <p className={editorial.meta}>
          Also:{" "}
          <Link href="/open-source-architecture-2026">
            what these diagrams show across the top 1,000
          </Link>{" "}
          · <Link href="/browse">every diagram</Link> ·{" "}
          <a href={`${POPULAR_PATH}.md`}>Markdown</a>
        </p>
        <ol className={`${editorial.ranked} ${editorial.rankedTop}`}>
          {POPULAR.entries.map((entry, index) => (
            <li key={entry.repository}>
              <span className={editorial.rank}>{index + 1}.</span>
              <div className="min-w-0">
                <p className={editorial.repoLine}>
                  <Link
                    href={repositoryPath(entry.repository)}
                    className={editorial.repoName}
                  >
                    {entry.repository}
                  </Link>
                  <span className={editorial.repoMeta}>
                    {formatStars(entry.stars)} stars
                    {entry.language ? ` · ${entry.language}` : ""}
                  </span>
                </p>
                {entry.summary && (
                  <p className={editorial.repoDesc}>{entry.summary}</p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </article>
    </Editorial>
  );
}
