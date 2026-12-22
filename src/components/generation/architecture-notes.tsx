"use client";

import { memo, useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ChevronDown, FileText } from "lucide-react";
import { ProseBlocks, type ProseClasses } from "./architecture-prose";
import { explanationOutline } from "./explanation-outline";
import styles from "./generation.module.css";

const PROSE: ProseClasses = {
  heading: styles.noteHeading,
  subheading: styles.noteGroup,
  list: styles.list,
  rows: styles.rows,
  rowName: styles.rowName,
  rowPath: styles.rowPath,
  rowText: styles.rowText,
  ends: styles.ends,
};

export const ArchitectureNotes = memo(function ArchitectureNotes({
  text = "",
  streaming,
  initiallyExpanded = false,
}: {
  text?: string;
  streaming: boolean;
  initiallyExpanded?: boolean;
}) {
  const id = useId();
  const paneRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const [expanded, setExpanded] = useState(initiallyExpanded);

  useEffect(() => {
    if (!streaming || !followingRef.current || !expanded) return;
    const frame = requestAnimationFrame(() => {
      const pane = paneRef.current;
      if (pane) pane.scrollTop = pane.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [text, expanded, streaming]);

  return (
    <div
      className={styles.notes}
      data-streaming={streaming && Boolean(text)}
      data-waiting={(streaming && !text) || undefined}
    >
      <button
        type="button"
        className={styles.notesToggle}
        aria-label="Architecture overview"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded((value) => !value)}
      >
        <FileText size={15} aria-hidden="true" />
        <span>Architecture overview</span>
        <span className={styles.notesState}>
          {text
            ? streaming
              ? "Live"
              : "Read"
            : streaming
              ? "Thinking"
              : "Up next"}
        </span>
        <ChevronDown size={15} className={styles.chevron} aria-hidden="true" />
      </button>
      <div id={id} hidden={!expanded}>
        {expanded && (
          <div
            ref={paneRef}
            className={styles.notesBody}
            data-testid="generation-stream"
            role="region"
            aria-label="Architecture overview"
            tabIndex={text ? 0 : -1}
            onScroll={(event) => {
              const pane = event.currentTarget;
              const atBottom =
                pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40;
              followingRef.current = atBottom;
              setFollowing(atBottom);
            }}
          >
            {text ? (
              <div key="prose" className={styles.prose}>
                <ProseBlocks
                  blocks={explanationOutline(text).blocks}
                  classes={PROSE}
                  headingLevel={4}
                />
                {streaming && (
                  <span className={styles.cursor} aria-hidden="true" />
                )}
              </div>
            ) : (
              <div key="empty" className={styles.notesEmpty}>
                <p className={streaming ? "sr-only" : undefined}>
                  A live overview will appear here as we analyze the repository.
                </p>
                {/* Where the first words will land: they take its place. */}
                {streaming && (
                  <div className={styles.notesWaiting} aria-hidden="true">
                    <i />
                    <i />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {expanded && !following && streaming && (
          <button
            type="button"
            className={styles.followButton}
            onClick={() => {
              followingRef.current = true;
              setFollowing(true);
              if (paneRef.current)
                paneRef.current.scrollTop = paneRef.current.scrollHeight;
            }}
          >
            <ArrowDown size={13} aria-hidden="true" /> Follow latest
          </button>
        )}
      </div>
    </div>
  );
});
