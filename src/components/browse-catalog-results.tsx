"use client";

import { ArrowRight, Star } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useState, type ReactNode, type RefObject } from "react";

import { readyLazy } from "~/components/ready-lazy";
import { IntentLink } from "~/components/intent-link";
import {
  buildBrowseHref,
  type BrowsePageResult,
  type BrowseIndexEntry,
} from "~/features/browse/catalog";
import { foldBrowseEntries } from "~/features/browse/renames";
import { BrowseCatalogPagination } from "~/components/browse-catalog-pagination";
import {
  formatGeneratedAgo,
  formatGeneratedAt,
  formatGeneratedAtUtc,
  formatStarCount,
  HOVER_PREVIEW_OPEN_DELAY_MS,
  type HoverPreviewState,
  type HoverPreviewStatus,
  type PreviewDiagram,
} from "~/components/browse-catalog-shared";
import { RepoName } from "~/components/e6/repo-name";
import { GitHubIcon } from "~/components/icons/github-icon";
import { SponsorCatalogRow } from "~/components/sponsor-slot";
import { useHydrated } from "~/hooks/use-hydrated";
import styles from "./browse-catalog.module.css";

// The hover preview only shows on a desktop, on hover: its drawing code
// loads once hovering is possible, never with the page.
const loadPreview = () =>
  import("~/components/browse-diagram-preview").then(
    (module) => module.BrowseDiagramPreview,
  );
const BrowseDiagramPreview = readyLazy(loadPreview, "BrowseDiagramPreview");

interface BrowseCatalogResultsProps {
  /** Beside the count (the phone's quick order switch). */
  countAside?: ReactNode;
  desktopHoverEnabled: boolean;
  handlePageChange: (nextPage: number) => void;
  /** The pointer left a row (the next row it enters keeps the card open). */
  handleRepoHoverEnd: () => void;
  /** `nearby`: the listings above and below, made ready while it is open. */
  handleRepoHoverStart: (
    item: BrowseIndexEntry,
    row: HTMLElement,
    nearby?: BrowseIndexEntry[],
  ) => void;
  hoverPreview: HoverPreviewState | null;
  hoverPreviewDiagram: PreviewDiagram | null;
  hoverPreviewStatus: HoverPreviewStatus;
  /** Where Previous and Next point (the address keeps the visitor's order). */
  hrefForPage?: (page: number) => string;
  onPrefetchPage?: (page: number) => void;
  result: BrowsePageResult;
  /** The count line, where focus lands after Previous or Next. */
  resultsStartRef?: RefObject<HTMLParagraphElement | null>;
  /** A slow request for the next results is still on its way. */
  updating?: boolean;
}

const totalCountFormatter = new Intl.NumberFormat("en");

/** The current time, a minute at a time, so "3 min ago" stays true. */
function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/**
 * How long ago, with the full date on hover. The server's copy may be cached
 * for a while, so once hydrated the element is replaced with the visitor's
 * own clock and time zone.
 */
function GeneratedAtTime({ now, value }: { now: number; value: string }) {
  const hydrated = useHydrated();

  return (
    <time
      key={hydrated ? "local" : "server"}
      dateTime={value}
      title={
        hydrated
          ? `Generated ${formatGeneratedAt(value)}`
          : `Generated ${formatGeneratedAtUtc(value)}`
      }
      className={styles.when}
      suppressHydrationWarning
    >
      {formatGeneratedAgo(value, now)}
    </time>
  );
}

export function BrowseCatalogResults({
  countAside,
  desktopHoverEnabled,
  handlePageChange,
  handleRepoHoverEnd,
  handleRepoHoverStart,
  hoverPreview,
  hoverPreviewDiagram,
  hoverPreviewStatus,
  hrefForPage,
  onPrefetchPage,
  result,
  resultsStartRef,
  updating = false,
}: BrowseCatalogResultsProps) {
  const now = useMinuteClock();
  useEffect(() => {
    if (desktopHoverEnabled) void BrowseDiagramPreview.preload();
  }, [desktopHoverEnabled]);
  const listings = foldBrowseEntries(result.items, {
    searching: result.q.trim() !== "",
  });
  const showingStart =
    result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const showingEnd = Math.min(result.total, result.page * result.pageSize);

  return (
    <>
      <p ref={resultsStartRef} tabIndex={-1} className={styles.count}>
        <span>
          <strong>
            {showingStart}–{showingEnd}
          </strong>{" "}
          of <strong>{totalCountFormatter.format(result.total)}</strong>
          <span className={styles.countNoun}> public diagrams</span>
        </span>
        {updating ? (
          <span className={styles.updating}>Updating results...</span>
        ) : null}
        {countAside}
      </p>

      <div className={`e6-pocket ${styles.tray}`} data-browse-tray>
        <table className={styles.table}>
          <caption className="sr-only">Public repository diagrams</caption>
          <thead>
            <tr>
              <th className="e6-kicker">Repository</th>
              <th className="e6-kicker">Language</th>
              <th className={`e6-kicker ${styles.num}`}>Stars</th>
              <th className="e6-kicker">Generated</th>
              <th>
                <span className="sr-only">Links</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {listings.flatMap(({ item, formerly, oldName }, index) => {
              const label = `${item.username}/${item.repo}`;
              const diagramPath = `/${encodeURIComponent(item.username)}/${encodeURIComponent(item.repo)}`;
              const githubPath = `https://github.com/${item.username}/${item.repo}`;

              const row = (
                <tr
                  key={label}
                  className={styles.row}
                  onMouseEnter={(event) =>
                    handleRepoHoverStart(item, event.currentTarget, [
                      ...(listings[index + 1]
                        ? [listings[index + 1]!.item]
                        : []),
                      ...(index > 0 ? [listings[index - 1]!.item] : []),
                      ...(listings[index + 2]
                        ? [listings[index + 2]!.item]
                        : []),
                    ])
                  }
                  onMouseLeave={handleRepoHoverEnd}
                >
                  <td className={styles.nameCell}>
                    {/* The name is the row's link: the whole strip opens the diagram. */}
                    <IntentLink
                      href={diagramPath}
                      // The preview's own pause: a sweep across the rows
                      // fetches little (requests per address are limited).
                      dwellMs={HOVER_PREVIEW_OPEN_DELAY_MS}
                      title={
                        formerly
                          ? `${label} (formerly ${formerly.username}/${formerly.repo})`
                          : label
                      }
                      className={styles.nameLink}
                    >
                      <RepoName
                        owner={item.username}
                        repo={item.repo}
                        title={false}
                        className={styles.name}
                        ownerClassName={styles.owner}
                        slashClassName={styles.slash}
                        repoClassName={styles.repo}
                        after={
                          oldName ? (
                            <span
                              className={styles.renamed}
                              title="GitHub knows this repository under a newer name now"
                            >
                              old name
                            </span>
                          ) : undefined
                        }
                      />
                      {formerly && (
                        <span className={styles.formerly}>
                          formerly {formerly.username}/{formerly.repo}
                        </span>
                      )}
                    </IntentLink>
                  </td>
                  <td className={styles.languageCell}>
                    {item.language ? (
                      <span className={styles.language}>
                        <span className="sr-only">Language: </span>
                        {item.language}
                      </span>
                    ) : null}
                  </td>
                  <td className={styles.starsCell} data-row-facts>
                    <span className={styles.stars}>
                      <Star aria-hidden="true" className={styles.starIcon} />
                      <span className="sr-only">Stars: </span>
                      {formatStarCount(item.stargazerCount)}
                    </span>
                  </td>
                  <td className={styles.whenCell}>
                    <span className="sr-only">Generated </span>
                    <GeneratedAtTime now={now} value={item.lastSuccessfulAt} />
                  </td>
                  <td className={styles.linksCell}>
                    <a
                      href={githubPath}
                      aria-label={`${label} on GitHub`}
                      title="Open on GitHub"
                      className={styles.github}
                    >
                      <GitHubIcon
                        className={styles.githubIcon}
                        aria-hidden="true"
                      />
                    </a>
                    <ArrowRight aria-hidden="true" className={styles.go} />
                  </td>
                </tr>
              );
              // Its own stable key keeps the ad row mounted while searches,
              // filters, sorting and paging replace the listings around it.
              return index === 1
                ? [<SponsorCatalogRow key="sponsor" />, row]
                : [row];
            })}
          </tbody>
        </table>
      </div>

      <BrowseCatalogPagination
        hrefForPage={
          hrefForPage ?? ((page) => buildBrowseHref({ ...result, page }))
        }
        onPageChange={handlePageChange}
        onPrefetchPage={onPrefetchPage}
        page={result.page}
        totalPages={result.totalPages}
      />

      {desktopHoverEnabled && hoverPreview && typeof document !== "undefined"
        ? createPortal(
            <div
              key={hoverPreview.key}
              className={`pointer-events-none fixed z-40 hidden lg:block ${styles.previewAnchor}`}
              data-instant={hoverPreview.instant || undefined}
              data-placement={hoverPreview.placement}
              style={{
                left: hoverPreview.left,
                top: hoverPreview.top,
                width: `${hoverPreview.width}px`,
              }}
            >
              <BrowseDiagramPreview
                diagram={hoverPreviewDiagram}
                repoLabel={hoverPreview.repoLabel}
                width={hoverPreview.width}
                status={
                  hoverPreviewStatus === "idle" ? "loading" : hoverPreviewStatus
                }
              />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
