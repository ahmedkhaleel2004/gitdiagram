"use client";

import { useState } from "react";
import {
  ArrowDown,
  Check,
  ChevronDown,
  FileCode2,
  GitBranch,
  Layers2,
} from "lucide-react";
import type { DiagramStreamState } from "~/features/diagram/types";
import { ArchitectureNotes } from "./architecture-notes";
import { storedExplanationText } from "~/features/diagram/legacy-explanation";
import { DiagramConnections } from "./diagram-connections";
import { generationStep } from "./progress";
import styles from "./workspace.module.css";

export function GenerationActivity({
  state,
  repository,
  overview = true,
  live = false,
  onSeeConnections,
}: {
  state: DiagramStreamState;
  /** "owner/repo", to link each connection's evidence on GitHub. */
  repository?: string;
  /** Offer the architecture overview (left out when the page shows it). */
  overview?: boolean;
  /** A run on the page: its overview opens as it is written. */
  live?: boolean;
  /** The connections are listed on the page: this opens that list. */
  onSeeConnections?: () => void;
}) {
  const step = generationStep(state.status);
  const streaming = [
    "explanation_sent",
    "explanation",
    "explanation_chunk",
  ].includes(state.status);
  const explanation = state.explanation
    ? storedExplanationText(state.explanation)
    : "";
  return (
    <>
      <div className={styles.activityFacts}>
        {state.sourceFileCount !== undefined && (
          <div className={styles.detailRow}>
            <FileCode2 size={14} aria-hidden="true" />
            {state.sourceFileCount} source{" "}
            {state.sourceFileCount === 1 ? "file" : "files"} read
            <Check size={13} aria-hidden="true" />
          </div>
        )}
        {step >= 2 && state.explanation && (
          <div className={styles.detailRow}>
            <Layers2 size={14} aria-hidden="true" /> Architecture analyzed
            <Check size={13} aria-hidden="true" />
          </div>
        )}
        {state.graph && (
          <div className={styles.detailRow}>
            <GitBranch size={14} aria-hidden="true" />
            {state.graph.nodes.length} components · {state.graph.edges.length}{" "}
            connections
          </div>
        )}
      </div>
      {explanation && overview && (
        <div className={styles.excerpt}>
          <ArchitectureNotes
            text={explanation}
            streaming={streaming}
            initiallyExpanded={live}
          />
        </div>
      )}
      {repository &&
        state.status === "complete" &&
        state.graph &&
        (onSeeConnections ? (
          <button
            type="button"
            className={styles.seeConnections}
            onClick={onSeeConnections}
          >
            <GitBranch size={14} aria-hidden="true" />
            <span>
              All {state.graph.edges.length} connections, listed below
            </span>
            <ArrowDown size={14} aria-hidden="true" />
          </button>
        ) : (
          <DiagramConnections graph={state.graph} repository={repository} />
        ))}
    </>
  );
}

export function ExpandedActivity({ state }: { state: DiagramStreamState }) {
  const [expanded, setExpanded] = useState(true);
  if (!state.explanation && state.sourceFileCount === undefined && !state.graph)
    return null;
  return (
    <details
      className={styles.details}
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        Info <ChevronDown size={12} aria-hidden="true" />
      </summary>
      <div className={styles.detailBody}>
        <GenerationActivity state={state} live />
      </div>
    </details>
  );
}
