"use client";

import type { RefObject } from "react";
import { useToolbarMenu } from "./use-toolbar-menu";
import { Ellipsis, RotateCcw } from "lucide-react";
import styles from "./workspace.module.css";

// Keep Regenerate one step away from the everyday controls. It costs a run.
export function MoreMenu({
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

  // Off on featured examples, but still a key you can reach and read: it
  // says why (aria-disabled, so it keeps focus and its reason).
  const regenerateRow = (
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
        <span>Regenerate</span>
        <small id={`${id}-regenerate`} aria-hidden="true">
          {regenerateDisabled
            ? "Featured examples stay as they are."
            : "Draws it again from the latest code."}
        </small>
      </span>
    </button>
  );

  return (
    <div className={styles.moreControl} ref={container}>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.actionButton} ${styles.moreKey}`}
        disabled={disabled}
        aria-label="More"
        title="More"
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => toggle(event.detail)}
      >
        <Ellipsis size={17} aria-hidden="true" />
      </button>
      <div
        id={id}
        className={`${styles.exportMenu} ${styles.moreMenu}`}
        role="group"
        aria-label="More actions"
        data-open={open}
        data-motion={pointerMotion}
        aria-hidden={!open}
        inert={!open}
      >
        {regenerateRow}
      </div>
    </div>
  );
}
