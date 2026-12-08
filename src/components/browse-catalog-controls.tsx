"use client";

import { ChevronDown, Search } from "lucide-react";

import type { BrowseSort } from "~/features/browse/catalog";
import styles from "./browse-catalog.module.css";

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
  onSortChange: (value: BrowseSort) => void;
  searchInput: string;
  sort: BrowseSort;
}

export function BrowseCatalogControls({
  minStars,
  onMinStarsChange,
  onSearchChange,
  onSortChange,
  searchInput,
  sort,
}: BrowseCatalogControlsProps) {
  return (
    <div className={styles.controls} data-browse-controls>
      <label className={styles.field}>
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
            className={`e6-input ${styles.searchInput}`}
          />
        </span>
      </label>

      <label className={styles.field}>
        <span className={`e6-kicker ${styles.fieldLabel}`}>Sort</span>
        <span className={`e6-key-quiet ${styles.select}`}>
          <select
            value={sort}
            onChange={(event) => onSortChange(event.target.value as BrowseSort)}
          >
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
  );
}
