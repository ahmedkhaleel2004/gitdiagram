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
  HUBS_DESCRIPTION,
  HUBS_TITLE,
  HUB_METHOD,
  hubsIndexJsonLd,
} from "~/features/architecture-hubs/content";
import {
  HUBS_PATH,
  HUB_MAX_REPOSITORIES,
  hubHeadingParts,
  hubPath,
  type HubSummary,
} from "~/features/architecture-hubs/hubs";
import { articleMetadata } from "~/features/guide/article-metadata";
import { richText } from "~/features/guide/rich-text";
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

function HubList({ hubs }: { hubs: HubSummary[] }) {
  return (
    <ul className={editorial.cards}>
      {hubs.map((hub) => {
        // The card leads with the language or kind; the link still reads
        // as the hub's full heading.
        const { lead, rest } = hubHeadingParts(hub);
        return (
          <li key={hub.slug}>
            <div className={`e6-card ${editorial.card}`}>
              <p className={editorial.cardHead}>
                <Link href={hubPath(hub.slug)} className={editorial.cardTitle}>
                  <span className={editorial.cardLead}>{lead}</span>
                  <span className={editorial.cardRest}>{rest}</span>
                </Link>
                <span className={editorial.cardCount}>
                  {/* A full hub is cut at its cap: it holds the top ones. */}
                  {hub.total >= HUB_MAX_REPOSITORIES
                    ? `Top ${hub.total.toLocaleString("en-US")} diagrams`
                    : `${hub.total.toLocaleString("en-US")} diagrams`}
                </span>
              </p>
              <p className={editorial.cardNote}>
                Most starred:{" "}
                {hub.top.map((name, position) => (
                  <span key={name}>
                    {position > 0 && ", "}
                    <Link href={`/${name.toLowerCase()}`} prefetch={false}>
                      {name}
                    </Link>
                  </span>
                ))}
              </p>
            </div>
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
      <EditorialSection id="by-language" heading="By language">
        <HubList hubs={languages} />
      </EditorialSection>
      {kinds.length > 0 && (
        <EditorialSection id="by-kind" heading="By kind of project">
          <HubList hubs={kinds} />
        </EditorialSection>
      )}
      <p className={`${editorial.small} ${editorial.method}`}>
        {richText(HUB_METHOD)}
      </p>
    </Editorial>
  );
}
