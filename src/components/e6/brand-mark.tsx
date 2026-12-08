import { cn } from "~/lib/utils";

import styles from "./brand-mark.module.css";

/**
 * GitDiagram's mark: a commit and its branch running into a purple key, on
 * a small dark keycap. The same drawing is the favicon (src/app/icon.svg).
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn(styles.mark, className)} aria-hidden="true">
      <svg viewBox="0 0 26 26">
        <path
          d="M8.5 8.5v4.2q0 2.3 2.3 2.3h6.7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity=".85"
        />
        <circle cx="8.5" cy="8" r="2.4" fill="currentColor" />
        <rect
          x="15.6"
          y="12.6"
          width="5"
          height="5"
          rx="1.4"
          className={styles.key}
          strokeWidth=".9"
        />
      </svg>
    </span>
  );
}
