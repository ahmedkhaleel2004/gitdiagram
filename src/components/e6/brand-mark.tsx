import { useId } from "react";

import { cn } from "~/lib/utils";

import {
  MARK_FACES,
  MARK_OUTLINE,
  MARK_RIM,
  MARK_SHINE,
} from "./brand-mark-drawing";

import styles from "./brand-mark.module.css";

/**
 * GitDiagram's mark: a purple block with its front corner cut away, lit
 * inside. One idea: open any codebase up and see inside. The same drawing is
 * the favicon (src/app/icon.svg), the app icon and the mark on share cards
 * (src/server/og/e6.tsx).
 */
export function BrandMark({ className }: { className?: string }) {
  const clip = `gd-mark-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <span className={cn(styles.mark, className)} aria-hidden="true">
      <svg viewBox="2 2 60 60">
        <defs>
          <clipPath id={clip}>
            <path d={MARK_OUTLINE} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clip})`} strokeLinejoin="round">
          {MARK_FACES.map(([points, fill]) => (
            <polygon
              key={points}
              points={points}
              fill={fill}
              stroke={fill}
              strokeWidth="1.6"
            />
          ))}
          {MARK_SHINE.map(([d, width, opacity]) => (
            <path
              key={d}
              d={d}
              fill="none"
              stroke="#fff"
              strokeOpacity={opacity}
              strokeWidth={width}
              strokeLinecap="round"
            />
          ))}
        </g>
        <path
          className={styles.rim}
          d={MARK_OUTLINE}
          fill="none"
          strokeWidth={MARK_RIM.width}
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
