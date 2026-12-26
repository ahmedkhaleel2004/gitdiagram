"use client";

import type { RefObject } from "react";
import { useToolbarMenu } from "./use-toolbar-menu";
import { ChevronDown, RotateCcw } from "lucide-react";
import styles from "./workspace.module.css";

// Show the action up front, but confirm before spending a run.
export function RegenerateMenu({
  triggerRef,
  disabled,
  onRegenerate,
  regenerateDisabled,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled: boolean;
  onRegenerate: () => void;
  regenerateDisabled: boolean;
}) {
  const { id, container, open, pointerMotion, toggle, close } = useToolbarMenu(
    triggerRef,
    disabled,
  );

  return (
    <div className={styles.regenerateControl} ref={container}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.actionButton}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => toggle(event.detail)}
      >
        <RotateCcw size={15} aria-hidden="true" /> Regenerate{" "}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <div
        id={id}
        className={`${styles.exportMenu} ${styles.regenerateMenu}`}
        role="group"
        aria-label="Confirm regeneration"
        data-open={open}
        data-motion={pointerMotion}
        aria-hidden={!open}
        inert={!open}
      >
        {/* Off on featured examples, but still a key you can reach and read:
            it says why (aria-disabled, so it keeps focus and its reason). */}
        <button
          type="button"
          className={styles.menuRow}
          data-regenerate=""
          aria-disabled={regenerateDisabled || undefined}
          aria-describedby={`${id}-regenerate`}
          onClick={() => {
            if (regenerateDisabled) return;
            close();
            onRegenerate();
          }}
        >
          <RotateCcw size={16} aria-hidden="true" />
          <span className={styles.menuRowText}>
            <span>Regenerate now</span>
            <small id={`${id}-regenerate`} aria-hidden="true">
              {regenerateDisabled
                ? "Featured examples stay as they are."
                : "Uses one run to draw the latest code."}
            </small>
          </span>
        </button>
      </div>
    </div>
  );
}
