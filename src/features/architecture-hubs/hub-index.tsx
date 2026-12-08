"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import styles from "./hub-index.module.css";

export interface HubIndexEntry {
  href: string;
  /** "Python", or "AI agent". */
  lead: string;
  /** The rest of the hub's heading, " project architecture examples": kept
   *  in the link for readers and search engines, not shown. */
  rest: string;
  /** "Top 1,000" or "871". */
  count: string;
}

/**
 * Every hub of one kind as a compact index: the name and its count on one
 * line each, in columns. With `filter`, a field above narrows it as you
 * type (the full list is in the page either way).
 */
export function HubIndex({
  entries,
  filter,
}: {
  entries: HubIndexEntry[];
  /** The field's label, such as "Find a language". */
  filter?: string;
}) {
  const [query, setQuery] = useState("");
  const fieldId = useId();
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? entries.filter((entry) => entry.lead.toLowerCase().includes(needle))
    : entries;

  return (
    <div className={styles.index}>
      {filter && (
        <div className={styles.filter}>
          <label htmlFor={fieldId} className="sr-only">
            {filter}
          </label>
          <div className={`e6-well ${styles.well}`}>
            <Search aria-hidden="true" />
            <input
              id={fieldId}
              type="search"
              className={`e6-input ${styles.input}`}
              placeholder={filter}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
            />
          </div>
          <p className={styles.status} aria-live="polite">
            {needle
              ? shown.length === 0
                ? `Nothing matches “${query.trim()}”.`
                : `${shown.length} of ${entries.length}`
              : `${entries.length} in all`}
          </p>
        </div>
      )}
      {shown.length > 0 && (
        <ul className={styles.list}>
          {shown.map((entry) => (
            <li key={entry.href}>
              <Link href={entry.href} className={styles.entry}>
                <span className={styles.name}>
                  {entry.lead}
                  <span className="sr-only">{entry.rest}</span>
                </span>
                <span className={styles.count}>{entry.count}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
