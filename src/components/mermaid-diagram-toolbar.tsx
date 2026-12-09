"use client";

import type { ReactNode, RefObject } from "react";
import { Expand, Minus, Plus, Scan } from "lucide-react";

import type { ZoomReadout } from "~/hooks/use-mermaid-viewport";

import styles from "./mermaid-diagram-toolbar.module.css";

interface MermaidDiagramToolbarProps {
  zoom: ZoomReadout;
  readoutRef?: RefObject<HTMLSpanElement | null>;
  isPanZoomReady: boolean;
  /** Top right in the page; bottom centre full screen, under the thumb. */
  placement?: "top" | "bottom";
  onFit: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** The diagram at its own size (100%), where every name reads. */
  onActualSize: () => void;
  /** Offered in the page: opens the diagram full screen. */
  onExpand?: () => void;
  expandRef?: RefObject<HTMLButtonElement | null>;
  /** A line before the keys, across the frame's top (in the page). */
  status?: ReactNode;
}

/**
 * The viewer's keys, the same on every diagram, in the page and full
 * screen: −, the zoom, +, then the pair Fit (see everything) and 100% (the
 * diagram's own size, every name readable) and, in the page, full screen.
 */
export function MermaidDiagramToolbar({
  zoom,
  readoutRef,
  isPanZoomReady,
  placement = "top",
  onFit,
  onZoomIn,
  onZoomOut,
  onActualSize,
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
        <span ref={readoutRef} className={styles.readout} data-zoom-readout="">
          {zoom.label}
        </span>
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
      <div className={styles.pair} role="group" aria-label="View">
        <button
          type="button"
          disabled={!isPanZoomReady}
          aria-label="Fit: see the whole diagram"
          title="See the whole diagram"
          className={styles.pairKey}
          data-on={zoom.whole || undefined}
          onClick={onFit}
        >
          <Scan size={15} strokeWidth={2.1} aria-hidden="true" />
          <span>Fit</span>
        </button>
        <button
          type="button"
          disabled={!isPanZoomReady}
          aria-label="100%: every name readable"
          title="Its own size: every name readable"
          className={styles.pairKey}
          data-on={zoom.actual || undefined}
          onClick={onActualSize}
        >
          <span className={styles.actual}>100%</span>
        </button>
      </div>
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
