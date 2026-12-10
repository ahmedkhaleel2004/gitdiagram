"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import styles from "./readout.module.css";

/**
 * The overview under the diagram. On a phone a long one starts with its
 * opening paragraphs (the rest carry `.more`, hidden by CSS until asked);
 * everything is in the HTML either way, for search engines and agents.
 */
export function ExpandableProse({
  children,
  hasMore,
}: {
  children: ReactNode;
  hasMore: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.prose} data-collapsed={hasMore && !open}>
      {children}
      {hasMore && !open && (
        <button
          type="button"
          className={styles.readMore}
          onClick={() => setOpen(true)}
        >
          Read the whole overview
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
