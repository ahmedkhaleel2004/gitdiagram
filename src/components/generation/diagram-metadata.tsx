"use client";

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

// The browser's timezone is only known after hydration. Keep the server's
// reserved date space empty, then reveal the final local value once.
function localGeneratedTime(date: Date) {
  return generatedTimeFormatter.format(date);
}

/** "Generated Sep 22, 2026, 3:00 PM", in the reader's own time. */
export function GeneratedTime({ date }: { date: Date }) {
  const hydrated = useHydrated();
  return (
    <span
      className={styles.generatedTime}
      data-hydrated={hydrated}
      aria-hidden={!hydrated}
    >
      Generated{" "}
      <time dateTime={date.toISOString()} title={date.toISOString()}>
        {hydrated ? localGeneratedTime(date) : null}
      </time>
    </span>
  );
}

export function DiagramMetadata({
  lastGenerated,
  cost,
}: {
  /** Left out where Info already leads with it (GenerationActivity). */
  lastGenerated?: Date;
  cost?: GenerationCostSummary;
}) {
  if (!lastGenerated && !cost) return null;
  return (
    <div className={styles.resultMetadata}>
      {lastGenerated && <GeneratedTime date={lastGenerated} />}
      {cost && (
        <span>
          {cost.kind === "actual"
            ? "Generation cost"
            : "Estimated generation cost"}
          : {cost.display}
        </span>
      )}
    </div>
  );
}
