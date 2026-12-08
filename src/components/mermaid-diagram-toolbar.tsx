"use client";

import type { RefObject } from "react";
import { Expand, Minus, Plus, Scan } from "lucide-react";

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
  /** Offered in the page: opens the diagram full screen. */
  onExpand?: () => void;
  expandRef?: RefObject<HTMLButtonElement | null>;
}

/**
 * The viewer's keys: −, the zoom (100% is the diagram's own size), +, Fit
 * (the whole diagram) and, in the page, full screen.
 */
export function MermaidDiagramToolbar({
  zoom,
  isPanZoomReady,
  placement = "top",
  onFit,
  onZoomIn,
  onZoomOut,
  onExpand,
  expandRef,
}: MermaidDiagramToolbarProps) {
  return (
    <div
      data-diagram-toolbar
      className={styles.toolbar}
      data-placement={placement}
    >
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
