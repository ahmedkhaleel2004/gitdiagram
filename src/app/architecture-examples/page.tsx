import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import {
  FEATURED_EXAMPLES,
  HUBS_DESCRIPTION,
  HUBS_TITLE,
  HUB_METHOD,
  POPULAR_LANGUAGES,
  hubsIndexJsonLd,
} from "~/features/architecture-hubs/content";
import {
  HubIndex,
  type HubIndexEntry,
} from "~/features/architecture-hubs/hub-index";
import {
  HUBS_PATH,
  HUB_MAX_REPOSITORIES,
  hubHeadingParts,
  hubPath,
  type HubSummary,
} from "~/features/architecture-hubs/hubs";
import { articleMetadata } from "~/features/guide/article-metadata";
import { richText } from "~/features/guide/rich-text";
import { diagramPicturePath } from "~/features/situations/content";
import { readArchitectureHubs } from "~/server/storage/architecture-hubs-read";

// Every architecture hub. Read from storage on each request (the build has no
// storage access); the read itself is cached for hours.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...articleMetadata({
    path: HUBS_PATH,
    title: "Open-Source Architecture Examples by Language | GitDiagram",
    headline: HUBS_TITLE,
    description: HUBS_DESCRIPTION,
  }),
  alternates: {
    canonical: HUBS_PATH,
    types: { "text/markdown": `${HUBS_PATH}.md` },
  },
};

/** "Top 1,000" when a hub is cut at its cap (it holds the top ones). */
function hubCount(hub: HubSummary): string {
  return hub.total >= HUB_MAX_REPOSITORIES
    ? `Top ${hub.total.toLocaleString("en-US")}`
    : hub.total.toLocaleString("en-US");
}

function indexEntries(hubs: HubSummary[]): HubIndexEntry[] {
  return hubs.map((hub) => {
    const { lead, rest } = hubHeadingParts(hub);
    return { href: hubPath(hub.slug), lead, rest, count: hubCount(hub) };
  });
}

/** Popular languages first, in that order; the rest by size. */
function byPopularity(left: HubSummary, right: HubSummary): number {
  const rank = (hub: HubSummary) => {
    const at = POPULAR_LANGUAGES.indexOf(hub.name);
    return at === -1 ? POPULAR_LANGUAGES.length : at;
  };
  return rank(left) - rank(right) || right.total - left.total;
}

/** Three real diagrams to open straight away, each with its language. */
function Featured({ hubs }: { hubs: HubSummary[] }) {
  return (
    <ul className={editorial.featured}>
      {FEATURED_EXAMPLES.map(({ repo, language }) => {
        const hub = hubs.find(
          (candidate) =>
            candidate.kind === "language" && candidate.name === language,
        );
        const [owner, name] = repo.split("/");
        return (
          <li key={repo} className={`e6-card ${editorial.featuredCard}`}>
            <Link
              href={`/${repo}`}
              prefetch={false}
              className={editorial.featuredLink}
            >
              <span className={editorial.featuredPicture}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a stored diagram's picture, already sized */}
                <img
                  src={diagramPicturePath(repo)}
                  alt=""
                  width={1200}
                  height={630}
                  loading="lazy"
                  decoding="async"
                />
              </span>
              <span className={editorial.featuredName}>
                <span>{owner}/</span>
                {name}
              </span>
            </Link>
            <p className={editorial.featuredMeta}>
              {hub ? (
                <Link href={hubPath(hub.slug)} prefetch={false}>
                  More {language} examples
                </Link>
              ) : (
                language
              )}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

export default async function ArchitectureExamplesPage() {
  const index = await readArchitectureHubs();
  if (!index || index.hubs.length === 0) notFound();
  const languages = index.hubs.filter((hub) => hub.kind === "language");
  const kinds = index.hubs.filter((hub) => hub.kind === "type");
  const largest = Math.max(...index.hubs.map((hub) => hub.total));
  return (
    <Editorial width="wide">
      <JsonLd data={hubsIndexJsonLd(index)} />
      <EditorialHead
        kicker="Architecture examples"
        title={HUBS_TITLE}
        lede={
          <>
            Real architecture diagrams of open-source projects on GitHub,
            grouped by language and by kind of project. Each hub lists up to{" "}
            {largest.toLocaleString("en-US")} repositories, most stars first,
            and opens with what the most-starred ones have in common: how many
            components they draw, how often they keep a data store, ship a CLI
            or a web UI, and which files they are built around.
          </>
        }
      >
        <nav aria-label="Jump to" className={editorial.jump}>
          <a href="#by-language" className="e6-key-quiet">
            By language
            <span>{languages.length}</span>
          </a>
          {kinds.length > 0 && (
            <a href="#by-kind" className="e6-key-quiet">
              By kind of project
              <span>{kinds.length}</span>
            </a>
          )}
        </nav>
      </EditorialHead>
      <EditorialSection id="start-here" heading="Three to open first">
        <Featured hubs={index.hubs} />
      </EditorialSection>
      <EditorialSection id="by-language" heading="By language">
        <HubIndex
          entries={indexEntries([...languages].sort(byPopularity))}
          filter="Find a language"
        />
      </EditorialSection>
      {kinds.length > 0 && (
        <EditorialSection id="by-kind" heading="By kind of project">
          <HubIndex entries={indexEntries(kinds)} />
        </EditorialSection>
      )}
      <p className={`${editorial.small} ${editorial.method}`}>
        {richText(HUB_METHOD)}
      </p>
    </Editorial>
  );
}
