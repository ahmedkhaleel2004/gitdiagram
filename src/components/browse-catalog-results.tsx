"use client";

import Link from "next/link";
import { ArrowRight, Star } from "lucide-react";
import { createPortal } from "react-dom";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import {
  buildBrowseHref,
  type BrowsePageResult,
  type BrowseIndexEntry,
} from "~/features/browse/catalog";
import { BrowseCatalogPagination } from "~/components/browse-catalog-pagination";
import { BrowseDiagramPreview } from "~/components/browse-diagram-preview";
import {
  formatGeneratedAgo,
  formatGeneratedAt,
  formatGeneratedAtUtc,
  formatStarCount,
  type HoverPreviewState,
  type HoverPreviewStatus,
} from "~/components/browse-catalog-shared";
import { GitHubIcon } from "~/components/icons/github-icon";
import { SponsorCatalogRow } from "~/components/sponsor-slot";
import { useHydrated } from "~/hooks/use-hydrated";
import styles from "./browse-catalog.module.css";

interface BrowseCatalogResultsProps {
  closeHoverPreview: () => void;
  /** Beside the count (the phone's quick order switch). */
  countAside?: ReactNode;
  desktopHoverEnabled: boolean;
  handlePageChange: (nextPage: number) => void;
  handleRepoHoverStart: (item: BrowseIndexEntry, row: HTMLElement) => void;
  hoverPreview: HoverPreviewState | null;
  hoverPreviewDiagram: string | null;
  hoverPreviewStatus: HoverPreviewStatus;
  /** Where Previous and Next point (the address keeps the visitor's order). */
  hrefForPage?: (page: number) => string;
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

/** The width of a "…" in the same type as this element. */
function ellipsisWidth(like: HTMLElement) {
  const probe = document.createElement("span");
  probe.className = like.className;
  probe.textContent = "…";
  probe.style.cssText =
    "position:absolute;visibility:hidden;min-width:0;max-width:none";
  like.parentElement?.append(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}

/**
 * A cut owner name ends right at its "…": its box is trimmed to whole
 * (monospaced) letters plus the "…", so no sliver of space opens between
 * the "…" and the slash after it.
 */
function useWholeLetterOwners(tray: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = tray.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const trim = () => {
      let ellipsis: number | null = null;
      for (const owner of element.querySelectorAll<HTMLElement>(
        "[data-owner]",
      )) {
        owner.style.maxWidth = "";
        const letters = owner.textContent?.length ?? 0;
        if (!letters || owner.scrollWidth <= owner.clientWidth + 0.5) continue;
        const letter = owner.scrollWidth / letters;
        ellipsis ??= ellipsisWidth(owner);
        const kept = Math.floor((owner.clientWidth - ellipsis) / letter);
        // A hair over, so rounding never drops the last letter.
        owner.style.maxWidth = `${Math.max(0, kept) * letter + ellipsis + 0.25}px`;
      }
    };
    const observer = new ResizeObserver(trim);
    observer.observe(element);
    // The names' own font changes every width once it arrives.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) trim();
    });
    return () => {
      live = false;
      observer.disconnect();
    };
  });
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
  closeHoverPreview,
  countAside,
  desktopHoverEnabled,
  handlePageChange,
  handleRepoHoverStart,
  hoverPreview,
  hoverPreviewDiagram,
  hoverPreviewStatus,
  hrefForPage,
  result,
  resultsStartRef,
  updating = false,
}: BrowseCatalogResultsProps) {
  const now = useMinuteClock();
  const trayRef = useRef<HTMLDivElement>(null);
  useWholeLetterOwners(trayRef);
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

      <div
        ref={trayRef}
        className={`e6-pocket ${styles.tray}`}
        data-browse-tray
      >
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
            {result.items.flatMap((item, index) => {
              const label = `${item.username}/${item.repo}`;
              const diagramPath = `/${encodeURIComponent(item.username)}/${encodeURIComponent(item.repo)}`;
              const githubPath = `https://github.com/${item.username}/${item.repo}`;

              const row = (
                <tr
                  key={label}
                  className={styles.row}
                  onMouseEnter={(event) =>
                    handleRepoHoverStart(item, event.currentTarget)
                  }
                  onMouseLeave={closeHoverPreview}
                >
                  <td className={styles.nameCell}>
                    {/* The name is the row's link: the whole strip opens the diagram. */}
                    <Link
                      href={diagramPath}
                      prefetch={false}
                      title={label}
                      className={styles.nameLink}
                    >
                      <span className={styles.name} data-repo-name>
                        <span className={styles.owner} data-owner>
                          {item.username}
                        </span>
                        <span className={styles.slash}>/</span>
                        <span className={styles.repo}>{item.repo}</span>
                        {item.renamed && (
                          <span
                            className={styles.renamed}
                            title="GitHub knows this repository under a newer name now"
                          >
                            old name
                          </span>
                        )}
                      </span>
                    </Link>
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
                chart={hoverPreviewDiagram}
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
