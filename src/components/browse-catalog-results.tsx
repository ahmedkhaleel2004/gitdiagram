"use client";

import Link from "next/link";
import { ArrowRight, Star } from "lucide-react";
import { createPortal } from "react-dom";
import type { RefObject } from "react";

import {
  buildBrowseHref,
  type BrowsePageResult,
  type BrowseIndexEntry,
} from "~/features/browse/catalog";
import { BrowseCatalogPagination } from "~/components/browse-catalog-pagination";
import { BrowseDiagramPreview } from "~/components/browse-diagram-preview";
import {
  formatGeneratedAt,
  formatGeneratedAtUtc,
  formatStarCount,
  formatStarSummary,
  HOVER_PREVIEW_WIDTH_PX,
  type HoverPreviewState,
  type HoverPreviewStatus,
} from "~/components/browse-catalog-shared";
import { GitHubIcon } from "~/components/icons/github-icon";
import { SponsorCatalogRow } from "~/components/sponsor-slot";
import { useHydrated } from "~/hooks/use-hydrated";
import styles from "./browse-catalog.module.css";

interface BrowseCatalogResultsProps {
  closeHoverPreview: () => void;
  desktopHoverEnabled: boolean;
  handlePageChange: (nextPage: number) => void;
  handleRepoHoverMove: (
    item: BrowseIndexEntry,
    pointerPosition: { clientX: number; clientY: number },
  ) => void;
  handleRepoHoverStart: (
    item: BrowseIndexEntry,
    pointerPosition: { clientX: number; clientY: number },
  ) => void;
  hoverPreview: HoverPreviewState | null;
  hoverPreviewDiagram: string | null;
  hoverPreviewElementRef: RefObject<HTMLDivElement | null>;
  hoverPreviewStatus: HoverPreviewStatus;
  result: BrowsePageResult;
  /** A slow request for the next results is still on its way. */
  updating?: boolean;
}

const totalCountFormatter = new Intl.NumberFormat("en");

function GeneratedAtTime({ value }: { value: string }) {
  const hydrated = useHydrated();

  return (
    <time
      dateTime={value}
      title={formatGeneratedAtUtc(value)}
      className={styles.when}
    >
      {hydrated ? formatGeneratedAt(value) : formatGeneratedAtUtc(value)}
    </time>
  );
}

export function BrowseCatalogResults({
  closeHoverPreview,
  desktopHoverEnabled,
  handlePageChange,
  handleRepoHoverMove,
  handleRepoHoverStart,
  hoverPreview,
  hoverPreviewDiagram,
  hoverPreviewElementRef,
  hoverPreviewStatus,
  result,
  updating = false,
}: BrowseCatalogResultsProps) {
  const showingStart =
    result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const showingEnd = Math.min(result.total, result.page * result.pageSize);

  return (
    <>
      <p className={styles.count}>
        <span>
          <strong>
            {showingStart}–{showingEnd}
          </strong>{" "}
          of <strong>{totalCountFormatter.format(result.total)}</strong> public
          diagrams
        </span>
        {updating ? (
          <span className={styles.updating}>Updating results...</span>
        ) : null}
      </p>

      <div className={`e6-pocket ${styles.tray}`}>
        <table className={styles.table}>
          <caption className="sr-only">Public repository diagrams</caption>
          <thead>
            <tr>
              <th className="e6-kicker">Repository</th>
              <th className={`e6-kicker ${styles.num}`}>Stars</th>
              <th className="e6-kicker">Last Generated</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {result.items.flatMap((item, index) => {
              const diagramPath = `/${encodeURIComponent(item.username)}/${encodeURIComponent(item.repo)}`;
              const githubPath = `https://github.com/${item.username}/${item.repo}`;

              const row = (
                <tr
                  key={`${item.username}/${item.repo}`}
                  className={styles.row}
                >
                  <td
                    onMouseEnter={(event) => handleRepoHoverStart(item, event)}
                    onMouseMove={(event) => handleRepoHoverMove(item, event)}
                    onMouseLeave={closeHoverPreview}
                  >
                    <div
                      title={`${item.username}/${item.repo}`}
                      className={styles.nameCell}
                    >
                      <span
                        className={`e6-led ${styles.led}`}
                        aria-hidden="true"
                      />
                      <span className={styles.name} data-repo-name>
                        <span className={styles.owner}>{item.username}</span>
                        <span className={styles.slash}>/</span>
                        <wbr />
                        <span className={styles.repo}>{item.repo}</span>
                      </span>
                    </div>
                  </td>
                  <td className={styles.starsCell}>
                    <span className={styles.stars}>
                      <Star aria-hidden="true" className={styles.starIcon} />
                      {formatStarCount(item.stargazerCount)}
                    </span>
                  </td>
                  <td>
                    <div className={styles.meta}>
                      <span className={styles.metaStars}>
                        <Star aria-hidden="true" className={styles.starIcon} />
                        {formatStarSummary(item.stargazerCount)}
                      </span>
                      <span>
                        <span className="sr-only">Last generated </span>
                        <GeneratedAtTime value={item.lastSuccessfulAt} />
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className={styles.actions}>
                      <Link
                        href={diagramPath}
                        prefetch={false}
                        className={`e6-key-quiet ${styles.open}`}
                      >
                        Open Diagram
                        <ArrowRight
                          aria-hidden="true"
                          className={styles.openArrow}
                        />
                      </Link>
                      <Link
                        href={githubPath}
                        className={`e6-key-quiet ${styles.github}`}
                      >
                        <GitHubIcon
                          className={styles.githubIcon}
                          aria-hidden="true"
                        />
                        GitHub
                      </Link>
                    </div>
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
        hrefForPage={(page) => buildBrowseHref({ ...result, page })}
        onPageChange={handlePageChange}
        page={result.page}
        totalPages={result.totalPages}
      />

      {desktopHoverEnabled && hoverPreview && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={hoverPreviewElementRef}
              className="pointer-events-none fixed z-40 hidden lg:block"
              style={{
                left: 0,
                top: 0,
                transform: `translate3d(${hoverPreview.left}px, ${hoverPreview.top}px, 0)`,
                willChange: "transform",
                width: `${HOVER_PREVIEW_WIDTH_PX}px`,
              }}
            >
              <BrowseDiagramPreview
                chart={hoverPreviewDiagram}
                repoLabel={hoverPreview.repoLabel}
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
