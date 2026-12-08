"use client";

import { ChevronDown } from "lucide-react";
import type { GenerationCostSummary } from "~/features/diagram/cost";
import { useHydrated } from "~/hooks/use-hydrated";
import styles from "./workspace.module.css";

const generatedTimeFormatter = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const generatedDateFormatter = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

// The browser's timezone is only known after hydration. Keep the server's
// reserved date space empty, then reveal the final local value once.
function localGeneratedTime(date: Date) {
  return generatedTimeFormatter.format(date);
}

/**
 * "Generated Sep 22, 2026, 3:00 PM", in the reader's own time; `dateOnly`,
 * "Sep 22, 2026" (the time on hover).
 */
export function GeneratedTime({
  date,
  dateOnly = false,
}: {
  date: Date;
  dateOnly?: boolean;
}) {
  const hydrated = useHydrated();
  return (
    <span
      className={styles.generatedTime}
      data-hydrated={hydrated}
      data-date-only={dateOnly || undefined}
      aria-hidden={!hydrated}
    >
      {!dateOnly && "Generated "}
      <time
        dateTime={date.toISOString()}
        title={hydrated ? localGeneratedTime(date) : date.toISOString()}
      >
        {hydrated
          ? dateOnly
            ? generatedDateFormatter.format(date)
            : localGeneratedTime(date)
          : null}
      </time>
    </span>
  );
}

/**
 * The bottom of Info: what the diagram cost to make, kept but out of the
 * way in a closed disclosure.
 */
export function InfoDetails({ cost }: { cost?: GenerationCostSummary }) {
  if (!cost) return null;
  return (
    <details className={styles.infoDetails}>
      <summary>
        Details <ChevronDown size={12} aria-hidden="true" />
      </summary>
      <p>
        {cost.kind === "actual"
          ? "Generation cost"
          : "Estimated generation cost"}
        : {cost.display}
      </p>
    </details>
  );
}
