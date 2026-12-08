"use client";

import type { ReactNode, RefObject } from "react";
import { Expand, LocateFixed, Minus, Plus, Scan } from "lucide-react";

import type { ZoomReadout } from "~/hooks/use-mermaid-viewport";

import styles from "./mermaid-diagram-toolbar.module.css";

interface MermaidDiagramToolbarProps {
  zoom: ZoomReadout;
  isPanZoomReady: boolean;
  /** Top right in the page; bottom centre full screen, under the thumb. */
  placement?: "top" | "bottom";
  onFit: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** Back to the opening view, offered when that is not the whole (Fit). */
  onReset?: () => void;
  /** Offered in the page: opens the diagram full screen. */
  onExpand?: () => void;
  expandRef?: RefObject<HTMLButtonElement | null>;
  /** A line before the keys, across the frame's top (in the page). */
  status?: ReactNode;
}

/**
 * The viewer's keys: −, the zoom (100% is the diagram's own size), +, Fit
 * (the whole diagram), Reset (the view it opened at, when that is only part
 * of it) and, in the page, full screen.
 */
export function MermaidDiagramToolbar({
  zoom,
  isPanZoomReady,
  placement = "top",
  onFit,
  onZoomIn,
  onZoomOut,
  onReset,
  onExpand,
  expandRef,
  status,
}: MermaidDiagramToolbarProps) {
  return (
    <div
      data-diagram-toolbar
      className={styles.toolbar}
      data-placement={placement}
      data-status={status ? "" : undefined}
    >
      {status}
      <div className={styles.cluster}>
        <button
          type="button"
          aria-label="Zoom out"
          disabled={!isPanZoomReady || !zoom.canZoomOut}
          className={styles.key}
          onClick={onZoomOut}
        >
          <Minus size={16} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <span className={styles.readout}>{zoom.label}</span>
        <button
          type="button"
          aria-label="Zoom in"
          disabled={!isPanZoomReady || !zoom.canZoomIn}
          className={styles.key}
          onClick={onZoomIn}
        >
          <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      <button
        type="button"
        disabled={!isPanZoomReady}
        className={`e6-key-quiet ${styles.fit}`}
        onClick={onFit}
      >
        <Scan size={15} strokeWidth={2.1} aria-hidden="true" />
        Fit
      </button>
      {onReset && (
        <button
          type="button"
          disabled={!isPanZoomReady}
          aria-label="Reset view"
          title="Back to the opening view"
          className={`e6-key-quiet ${styles.fit}`}
          onClick={onReset}
        >
          <LocateFixed size={15} strokeWidth={2.1} aria-hidden="true" />
          Reset
        </button>
      )}
      {onExpand && (
        <button
          ref={expandRef}
          type="button"
          disabled={!isPanZoomReady}
          aria-label="Full screen"
          title="Full screen"
          className={`e6-key-quiet ${styles.square}`}
          onClick={onExpand}
        >
          <Expand size={15} strokeWidth={2.1} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
