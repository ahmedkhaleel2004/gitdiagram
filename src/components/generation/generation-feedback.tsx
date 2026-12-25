"use client";

import type { ReactNode } from "react";
import { CircleAlert, LockKeyhole, Pause } from "lucide-react";
import type { DiagramStreamState } from "~/features/diagram/types";
import { githubAccessTitle } from "~/features/diagram/github-access";
import { ActivityMark } from "./activity-mark";
import { useGenerationClock } from "./generation-status";
import { ExpandedActivity } from "./generation-activity";
import { feedbackState, pourPhase } from "./feedback-state";
import styles from "./workspace.module.css";

export function GenerationFeedback({
  state,
  active,
  renderFailed = false,
  engineFailed = false,
  hasPrevious = false,
  recovery,
}: {
  state: DiagramStreamState;
  active: boolean;
  renderFailed?: boolean;
  /** The layout engine did not load; the diagram itself is here. */
  engineFailed?: boolean;
  hasPrevious?: boolean;
  recovery?: ReactNode;
}) {
  const { seconds, now } = useGenerationClock({
    running: active,
    paused: false,
    startedAt: state.startedAt,
  });
  const feedback = feedbackState(state, active, renderFailed, seconds, now);
  const { failed, cancelled, quiet, title } = feedback;
  const description = engineFailed
    ? navigator.onLine
      ? "The code that draws it didn’t load. Try again won’t start a new run."
      : "You’re offline. It will draw when you’re back online."
    : feedback.description;
  return (
    <div
      className={styles.feedback}
      data-glide
      data-pour={pourPhase(state, active, failed, quiet)}
    >
      <div className={styles.statusLine}>
        {failed ? (
          cancelled ? (
            <Pause size={17} aria-hidden="true" />
          ) : !renderFailed && githubAccessTitle(state.errorCode) ? (
            <LockKeyhole size={17} aria-hidden="true" />
          ) : (
            <CircleAlert size={17} aria-hidden="true" />
          )
        ) : (
          <ActivityMark active={active && !quiet} />
        )}
        <h2
          className={styles.statusTitle}
          role={failed && !cancelled ? "alert" : undefined}
          aria-live="polite"
          aria-atomic="true"
        >
          {title}
        </h2>
        {!failed && (
          <span
            className={styles.elapsed}
            aria-label={`${seconds} seconds elapsed`}
          >
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
        )}
      </div>
      {description && <p className={styles.description}>{description}</p>}
      {hasPrevious && (
        <p className={styles.previousLabel}>Showing previous diagram</p>
      )}
      {failed && recovery && <div className={styles.recovery}>{recovery}</div>}
      <ExpandedActivity key={state.startedAt ?? "stored"} state={state} />
    </div>
  );
}
