"use client";

import type { MouseEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import styles from "./browse-catalog.module.css";

interface BrowseCatalogPaginationProps {
  /**
   * The address of a page, so Previous and Next are links crawlers follow.
   * Without it they are buttons (the /videos grid is static: its server HTML
   * is the first page whatever the address says).
   */
  hrefForPage?: (page: number) => string;
  onPageChange: (nextPage: number) => void;
  /** Called on hover or focus so the target page is warm before the click. */
  onPrefetchPage?: (nextPage: number) => void;
  page: number;
  totalPages: number;
}

const pageCount = new Intl.NumberFormat("en");

/** The key's words, with an arrow pointing the way it goes. */
function PageLabel({ label }: { label: "Previous" | "Next" }) {
  return label === "Previous" ? (
    <>
      <ChevronLeft aria-hidden="true" />
      Previous
    </>
  ) : (
    <>
      Next
      <ChevronRight aria-hidden="true" />
    </>
  );
}

/**
 * A page link that the catalog handles in place on a plain click; a
 * modified click (new tab) or a crawler follows the href.
 */
function PageLink({
  className,
  href,
  label,
  onNavigate,
  onPrefetch,
}: {
  className: string;
  href: string | undefined;
  label: "Previous" | "Next";
  onNavigate: () => void;
  onPrefetch?: () => void;
}) {
  const content = <PageLabel label={label} />;
  if (!href)
    return (
      <button
        type="button"
        onClick={onNavigate}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
        className={className}
      >
        {content}
      </button>
    );
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onNavigate();
  };
  return (
    <a
      href={href}
      onClick={handleClick}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      className={className}
    >
      {content}
    </a>
  );
}

export function BrowseCatalogPagination({
  hrefForPage,
  onPageChange,
  onPrefetchPage,
  page,
  totalPages,
}: BrowseCatalogPaginationProps) {
  const hasPreviousPage = page > 1;
  const hasNextPage = page < totalPages;
  const previousClass = `e6-key-quiet ${styles.pageKey}`;
  const nextClass = `e6-key ${styles.pageKey}`;

  return (
    <div className={styles.pager}>
      <p className={styles.pageOf}>
        Page {pageCount.format(page)} of {pageCount.format(totalPages)}
      </p>
      <div className={styles.pageKeys}>
        {hasPreviousPage ? (
          <PageLink
            href={hrefForPage?.(page - 1)}
            onNavigate={() => onPageChange(page - 1)}
            onPrefetch={
              onPrefetchPage ? () => onPrefetchPage(page - 1) : undefined
            }
            className={previousClass}
            label="Previous"
          />
        ) : (
          <button type="button" disabled className={previousClass}>
            <PageLabel label="Previous" />
          </button>
        )}
        {hasNextPage ? (
          <PageLink
            href={hrefForPage?.(page + 1)}
            onNavigate={() => onPageChange(page + 1)}
            onPrefetch={
              onPrefetchPage ? () => onPrefetchPage(page + 1) : undefined
            }
            className={nextClass}
            label="Next"
          />
        ) : (
          <button type="button" disabled className={nextClass}>
            <PageLabel label="Next" />
          </button>
        )}
      </div>
    </div>
  );
}
