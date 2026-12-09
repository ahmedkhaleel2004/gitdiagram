import { cn } from "~/lib/utils";

import styles from "./brand-mark.module.css";

/**
 * GitDiagram's mark: a purple block with its front corner cut away, lit
 * inside. One idea: open any codebase up and see inside. The same drawing is
 * the favicon (src/app/icon.svg), the app icon and the mark on share cards
 * (src/server/og/e6.tsx).
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn(styles.mark, className)} aria-hidden="true">
      <svg viewBox="2 2 60 60">
        <g strokeWidth="1.6" strokeLinejoin="round">
          <polygon
            points="32,4 56.25,18 32,32 7.75,18"
            fill="#d2a4fe"
            stroke="#d2a4fe"
          />
          <polygon
            points="7.75,18 32,32 32,60 7.75,46"
            fill="#a060f1"
            stroke="#a060f1"
          />
          <polygon
            points="32,32 56.25,18 56.25,46 32,60"
            fill="#6e22c9"
            stroke="#6e22c9"
          />
          <polygon
            points="19.88,25 32,18 32,32 19.88,39"
            fill="#d6bdf7"
            stroke="#d6bdf7"
          />
          <polygon
            points="44.12,25 32,18 32,32 44.12,39"
            fill="#f0e4ff"
            stroke="#f0e4ff"
          />
          <polygon
            points="32,46 19.88,39 32,32 44.12,39"
            fill="#fff"
            stroke="#fff"
          />
        </g>
        <path
          d="M7.75 18 32 4l24.25 14"
          fill="none"
          stroke="#fff"
          strokeOpacity=".75"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polygon
          className={styles.rim}
          points="32,4 56.25,18 56.25,46 32,60 7.75,46 7.75,18"
          fill="none"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
