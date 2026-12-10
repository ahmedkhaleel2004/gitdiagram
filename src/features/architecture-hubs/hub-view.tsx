import Link from "next/link";
import { IntentLink } from "~/components/intent-link";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import { richText } from "~/features/guide/rich-text";
import {
  HUBS_TITLE,
  HUB_METHOD,
  formatStars,
  hubFindings,
  hubItemPath,
  hubJsonLd,
  hubLead,
} from "./content";
import {
  HUBS_PATH,
  HUB_PAGE_SIZE,
  hubHeading,
  hubPath,
  type HubIndex,
  type HubPage,
  type HubSummary,
} from "./hubs";

// One hub page: what the most-starred diagrams have in common (page 1 only),
// then the repositories, with plain links to every page.

function Shares({ hub }: { hub: HubSummary }) {
  const shares = [...(hub.patterns?.shares ?? [])]
    .filter((item) => item.share >= 1)
    .sort((a, b) => b.share - a.share)
    .slice(0, 6);
  if (!hub.patterns || shares.length === 0) return null;
  return (
    <figure aria-labelledby="hub-shares-caption" className={editorial.chart}>
      <figcaption id="hub-shares-caption" className={editorial.chartTitle}>
        In the {hub.patterns.sample.toLocaleString("en-US")} most-starred
        diagrams
      </figcaption>
      <div className={editorial.bars}>
        {shares.map((item) => (
          <div key={item.key} className={editorial.bar}>
            <span className={editorial.barLabel}>{item.label}</span>
            <span className={editorial.barTrack}>
              <span
                className={editorial.barFill}
                style={{ width: `${Math.max(0.5, item.share)}%` }}
              />
            </span>
            <span className={editorial.barValue}>
              {Math.round(item.share)}%
            </span>
          </div>
        ))}
      </div>
    </figure>
  );
}

function Pagination({ hub, page }: { hub: HubSummary; page: number }) {
  if (hub.pages <= 1) return null;
  return (
    <nav aria-label="Pages">
      <ul className={editorial.pager}>
        {page > 1 && (
          <li>
            <Link
              href={hubPath(hub.slug, page - 1)}
              rel="prev"
              className={`e6-key-quiet ${editorial.pageKey}`}
            >
              ← Previous
            </Link>
          </li>
        )}
        {Array.from({ length: hub.pages }, (_, index) => index + 1).map(
          (number) => (
            <li key={number}>
              {number === page ? (
                <span
                  aria-current="page"
                  data-active="true"
                  className={`e6-key-quiet ${editorial.pageKey}`}
                >
                  {number}
                </span>
              ) : (
                <Link
                  href={hubPath(hub.slug, number)}
                  className={`e6-key-quiet ${editorial.pageKey}`}
                >
                  {number}
                </Link>
              )}
            </li>
          ),
        )}
        {page < hub.pages && (
          <li>
            <Link
              href={hubPath(hub.slug, page + 1)}
              rel="next"
              className={`e6-key-quiet ${editorial.pageKey}`}
            >
              Next →
            </Link>
          </li>
        )}
      </ul>
    </nav>
  );
}

function OtherHubs({ index, current }: { index: HubIndex; current: string }) {
  const others = (kind: HubSummary["kind"]) =>
    index.hubs.filter((hub) => hub.kind === kind && hub.slug !== current);
  return (
    <nav aria-label="More architecture examples" className={editorial.related}>
      <h2 className={editorial.relatedTitle}>More architecture examples</h2>
      {(["language", "type"] as const).map((kind) => (
        <div key={kind} className={editorial.chipGroup}>
          <p className="e6-kicker">
            {kind === "language" ? "By language" : "By kind"}
          </p>
          <ul className={editorial.chips}>
            {others(kind).map((hub) => (
              <li key={hub.slug}>
                <Link
                  href={hubPath(hub.slug)}
                  className={`e6-key-quiet ${editorial.chip}`}
                >
                  {kind === "language"
                    ? hub.name
                    : hubHeading(hub).replace(/ architecture examples$/, "")}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className={editorial.chipGroup}>
        <Link href={HUBS_PATH} className="e6-link">
          All architecture examples
        </Link>
      </p>
    </nav>
  );
}

export function HubView({
  index,
  hub,
  page,
}: {
  index: HubIndex;
  hub: HubSummary;
  page: HubPage;
}) {
  const from = (page.page - 1) * HUB_PAGE_SIZE;
  const findings = page.page === 1 ? hubFindings(hub) : [];
  return (
    <Editorial width="wide">
      <JsonLd data={hubJsonLd(hub, page)} />
      <EditorialHead
        kicker={
          <nav aria-label="Breadcrumb" className={editorial.crumbs}>
            <Link href={HUBS_PATH}>{HUBS_TITLE}</Link>
            {page.page > 1 && (
              <>
                <span className={editorial.crumbSep} aria-hidden="true">
                  /
                </span>
                <Link href={hubPath(hub.slug)}>{hub.name}</Link>
              </>
            )}
          </nav>
        }
        title={
          <>
            {hubHeading(hub)}
            {page.page > 1 && `, page ${page.page}`}
          </>
        }
        lede={hubLead(hub)}
      />
      {findings.map((text) => (
        <p key={text} className={editorial.finding}>
          {text}
        </p>
      ))}
      {page.page === 1 && <Shares hub={hub} />}
      <EditorialSection
        id="hub-list"
        heading={
          <>
            Repositories {from + 1}–{from + page.items.length} of{" "}
            {hub.total.toLocaleString("en-US")}
          </>
        }
      >
        <ol start={from + 1} className={editorial.ranked}>
          {page.items.map((item, position) => (
            <li key={`${item.owner}/${item.repo}`}>
              <span aria-hidden="true" className={editorial.rank}>
                {from + position + 1}
              </span>
              <div className="min-w-0">
                <p className={editorial.repoLine}>
                  <IntentLink
                    href={hubItemPath(item)}
                    className={editorial.repoName}
                  >
                    {item.owner}/{item.repo}
                  </IntentLink>
                  <span className={editorial.repoMeta}>
                    ★ {formatStars(item.stars)}
                    {item.language && ` · ${item.language}`}
                  </span>
                </p>
                {item.description && (
                  <p className={editorial.repoDesc}>{item.description}</p>
                )}
              </div>
            </li>
          ))}
        </ol>
        <Pagination hub={hub} page={page.page} />
      </EditorialSection>
      <p className={`${editorial.small} ${editorial.method}`}>
        {richText(HUB_METHOD)}
      </p>
      <OtherHubs index={index} current={hub.slug} />
    </Editorial>
  );
}
