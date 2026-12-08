"use client";

import { useId, useState } from "react";
import { ChevronDown, Search, SlidersHorizontal } from "lucide-react";

import type { BrowseSort } from "~/features/browse/catalog";
import styles from "./browse-catalog.module.css";

/** The select's value for a search's default order (not a stored sort). */
const BEST_MATCH = "best";

const sortOptions: Array<{ value: BrowseSort; label: string }> = [
  { value: "recent_desc", label: "Newest" },
  { value: "recent_asc", label: "Oldest" },
  { value: "stars_desc", label: "Most Stars" },
  { value: "stars_asc", label: "Least Stars" },
  { value: "name_asc", label: "Name (A-Z)" },
];

const minStarOptions = [
  { value: 0, label: "Any" },
  { value: 10, label: "10+" },
  { value: 100, label: "100+" },
  { value: 1000, label: "1,000+" },
];

export interface BrowseCatalogControlsProps {
  minStars: number;
  onMinStarsChange: (value: number) => void;
  onSearchChange: (value: string) => void;
  /** A picked order, or null to go back to the default for a search. */
  onSortChange: (value: BrowseSort | null) => void;
  searchInput: string;
  sort: BrowseSort;
  /**
   * Whether the visitor picked the order. A search nobody sorted lists its
   * best matches first; the select offers that as "Best match".
   */
  sortChosen?: boolean;
  /** The order the catalog takes when none is picked and nothing is searched. */
  defaultSort?: BrowseSort;
}

/**
 * The search field and the two filters. On phones the search stays in view
 * and the sort and star filter fold behind one Filter key beside it.
 */
export function BrowseCatalogControls({
  minStars,
  onMinStarsChange,
  onSearchChange,
  onSortChange,
  searchInput,
  sort,
  sortChosen = true,
  defaultSort = "recent_desc",
}: BrowseCatalogControlsProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const searching = searchInput.trim() !== "";
  const bestMatch = searching && !sortChosen;
  const sortChanged = sortChosen && sort !== defaultSort;
  const activeFilters = (sortChanged ? 1 : 0) + (minStars > 0 ? 1 : 0);

  return (
    <div
      className={styles.controls}
      data-browse-controls
      data-filters-open={filtersOpen || undefined}
    >
      <label className={`${styles.field} ${styles.searchField}`}>
        <span className={`e6-kicker ${styles.fieldLabel}`}>
          Search Repositories
        </span>
        <span className={`e6-well ${styles.search}`}>
          <Search aria-hidden="true" className={styles.searchIcon} />
          <input
            type="search"
            value={searchInput}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search owner/repo"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            className={`e6-input ${styles.searchInput}`}
          />
        </span>
      </label>

      <button
        type="button"
        aria-expanded={filtersOpen}
        aria-controls={filtersId}
        onClick={() => setFiltersOpen((open) => !open)}
        className={`e6-key-quiet ${styles.filterKey}`}
      >
        <SlidersHorizontal aria-hidden="true" />
        Filter
        {activeFilters > 0 && (
          <span className={styles.filterCount}>
            {activeFilters}
            <span className="sr-only"> active</span>
          </span>
        )}
      </button>

      <div
        id={filtersId}
        className={styles.filterFields}
        data-open={filtersOpen || undefined}
      >
        <label className={styles.field}>
          <span className={`e6-kicker ${styles.fieldLabel}`}>Sort</span>
          <span className={`e6-key-quiet ${styles.select}`}>
            <select
              aria-label="Sort"
              value={bestMatch ? BEST_MATCH : sort}
              onChange={(event) =>
                onSortChange(
                  event.target.value === BEST_MATCH
                    ? null
                    : (event.target.value as BrowseSort),
                )
              }
            >
              {searching && <option value={BEST_MATCH}>Best match</option>}
              {sortOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className={styles.chevron} />
          </span>
        </label>

        <label className={styles.field}>
          <span className={`e6-kicker ${styles.fieldLabel}`}>
            <span className={styles.short}>Min. stars</span>
            <span className={styles.long}>Minimum Stars</span>
          </span>
          <span className={`e6-key-quiet ${styles.select}`}>
            <select
              aria-label="Minimum Stars"
              value={String(minStars)}
              onChange={(event) =>
                onMinStarsChange(Number.parseInt(event.target.value, 10))
              }
            >
              {minStarOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className={styles.chevron} />
          </span>
        </label>
      </div>
    </div>
  );
}
