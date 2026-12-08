"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { GenerationCostSummary } from "~/features/diagram/cost";
import type { GenerationSessionAudit } from "~/features/diagram/graph";
import styles from "./generation-audit-panel.module.css";

interface GenerationAuditPanelProps {
  audit: GenerationSessionAudit | null | undefined;
  error?: string;
}

/** A long record, collapsed to its name until it is opened. */
function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className={styles.block}>
      <summary>
        {label}
        <ChevronDown size={13} aria-hidden="true" />
      </summary>
      <pre>{children}</pre>
    </details>
  );
}

function renderCostSummary(
  label: string,
  costSummary: GenerationCostSummary | null | undefined,
) {
  if (!costSummary) {
    return null;
  }

  return (
    <Block label={`${label}: ${costSummary.display}`}>
      {JSON.stringify(costSummary, null, 2)}
    </Block>
  );
}

/**
 * What the run recorded, for the person who wants to know why it failed:
 * the stage, the validator's or compiler's message, costs and the raw
 * attempts. Shown under the workspace's "Technical details".
 */
export function GenerationAuditPanel({
  audit,
  error,
}: GenerationAuditPanelProps) {
  if (!audit && !error) {
    return null;
  }
  const diagnosticMessage =
    audit?.validationError ?? audit?.compilerError ?? audit?.renderError;

  return (
    <div className={styles.panel}>
      <p className={styles.title} role={error ? "alert" : undefined}>
        {audit?.status === "failed"
          ? "We couldn't generate this diagram"
          : "Generation details"}
        {audit?.failureStage && (
          <span className={styles.stage}>
            Failure stage: {audit.failureStage}
          </span>
        )}
      </p>
      {error && <p className={styles.error}>{error}</p>}
      {diagnosticMessage && (
        <pre className={styles.diagnostic}>{diagnosticMessage}</pre>
      )}
      {audit && (
        <div className={styles.blocks}>
          {renderCostSummary("Estimated cost", audit.estimatedCost)}
          {renderCostSummary("Final cost", audit.finalCost)}
          {audit.stageUsages?.length ? (
            <Block label="Stage usage">
              {JSON.stringify(audit.stageUsages, null, 2)}
            </Block>
          ) : null}
          {audit.graphAttempts?.length ? (
            <Block label="Graph attempts">
              {JSON.stringify(audit.graphAttempts, null, 2)}
            </Block>
          ) : null}
          {audit.graph ? (
            <Block label="Graph JSON">
              {JSON.stringify(audit.graph, null, 2)}
            </Block>
          ) : null}
          {audit.compiledDiagram ? (
            <Block label="Compiled Mermaid">{audit.compiledDiagram}</Block>
          ) : null}
        </div>
      )}
    </div>
  );
}
