"use client";

import { Minus, Plus, ScanSearch } from "lucide-react";

import styles from "./mermaid-diagram-toolbar.module.css";

interface MermaidDiagramToolbarProps {
  formattedZoom: string;
  isPanZoomReady: boolean;
  onFit: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

/** The viewer's zoom keys: −, the zoom, +, and Fit (the whole diagram). */
export function MermaidDiagramToolbar({
  formattedZoom,
  isPanZoomReady,
  onFit,
  onZoomIn,
  onZoomOut,
}: MermaidDiagramToolbarProps) {
  return (
    <div data-diagram-toolbar className={styles.toolbar}>
      <div className={styles.cluster}>
        <button
          type="button"
          aria-label="Zoom out"
          disabled={!isPanZoomReady}
          className={styles.key}
          onClick={onZoomOut}
        >
          <Minus size={16} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <span className={styles.readout}>{formattedZoom}</span>
        <button
          type="button"
          aria-label="Zoom in"
          disabled={!isPanZoomReady}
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
        <ScanSearch size={15} aria-hidden="true" />
        Fit
      </button>
    </div>
  );
}
