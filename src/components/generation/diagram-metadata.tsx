"use client";

import type { GenerationCostSummary } from "~/features/diagram/cost";
import type { GenerationSessionAudit } from "~/features/diagram/graph";
import { modelDisplayName } from "~/features/diagram/model-name";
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

const tokenFormatter = new Intl.NumberFormat("en");

/** "$0.0026": the stored display, without the currency code. */
function costText(cost: GenerationCostSummary) {
  return cost.display.replace(/\s*USD$/, "");
}

/** How long the run took, from its audit: "13 s", "1 min 4 s". */
function runDuration(audit: GenerationSessionAudit) {
  if (audit.status !== "succeeded") return null;
  const ms = Date.parse(audit.updatedAt) - Date.parse(audit.createdAt);
  // Under a second or over an hour is not a run's time (a later write).
  if (!Number.isFinite(ms) || ms < 1000 || ms > 3_600_000) return null;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/**
 * What made the diagram and what it cost, as the stored audit records it:
 * the model, the cost, how long it took, the files it read and the tokens.
 * Nothing the audit does not record is shown.
 */
export function InfoFacts({
  cost,
  audit,
  sourceFiles,
}: {
  cost?: GenerationCostSummary;
  audit?: GenerationSessionAudit;
  /** Source files read, when the run on the page counted them. */
  sourceFiles?: number;
}) {
  const facts: { label: string; value: string; note?: string }[] = [];
  const model = audit?.model?.trim();
  if (model) {
    const analysis = audit?.analysisModel?.trim();
    facts.push({
      label: "Model",
      value: modelDisplayName(model),
      note:
        analysis && analysis !== model
          ? `Overview by ${modelDisplayName(analysis)}`
          : undefined,
    });
  }
  if (cost) {
    facts.push({
      label: "Cost",
      value: cost.kind === "actual" ? costText(cost) : `≈ ${costText(cost)}`,
      note: cost.kind === "actual" ? undefined : "Estimate",
    });
  }
  const duration = audit ? runDuration(audit) : null;
  if (duration) facts.push({ label: "Took", value: duration });
  const files = sourceFiles ?? audit?.sourcePaths?.length;
  if (files)
    facts.push({
      label: files === 1 ? "Source file" : "Source files",
      value: String(files),
    });
  const tokens = cost?.usage.totalTokens;
  if (tokens)
    facts.push({
      label: "Tokens",
      value: tokenFormatter.format(tokens),
    });
  if (facts.length === 0) return null;
  return (
    <dl className={styles.infoFacts}>
      {facts.map((fact) => (
        <div key={fact.label} className={styles.infoFact}>
          <dt>{fact.label}</dt>
          <dd>
            {fact.value}
            {fact.note && <small>{fact.note}</small>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
