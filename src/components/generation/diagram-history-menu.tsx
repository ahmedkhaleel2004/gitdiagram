"use client";

import { useEffect, useRef, useState } from "react";
import { Check, History } from "lucide-react";
import type { DiagramVersion } from "~/features/diagram/history";
import styles from "./workspace.module.css";

function formatVersionTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "Saved version";
  return new Date(parsed).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function DiagramHistoryMenu({
  versions,
  activeVersionId,
  onRevert,
  disabled,
}: {
  versions: DiagramVersion[];
  activeVersionId?: string;
  onRevert: (versionId: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (versions.length <= 1) return null;

  return (
    <div ref={containerRef} className={styles.exportControl}>
      <button
        type="button"
        className={styles.actionButton}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((value) => !value)}
      >
        <History size={14} aria-hidden="true" />
        History ({versions.length})
      </button>
      <div
        role="menu"
        aria-label="Previous diagram versions"
        className={styles.exportMenu}
        data-open={open}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="flex flex-col gap-1.5">
          {versions.map((version, index) => {
            const isCurrent = version.id === activeVersionId;
            const versionNumber = versions.length - index;
            return (
              <button
                key={version.id}
                type="button"
                role="menuitemradio"
                aria-checked={isCurrent}
                className={`${styles.exportActionButton} flex items-center justify-between gap-2 px-3 text-left`}
                onClick={() => {
                  if (!isCurrent) onRevert(version.id);
                  setOpen(false);
                }}
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    Version {versionNumber}
                    {index === 0 ? " (Latest)" : ""}
                  </span>
                  <span className="block text-[11px] opacity-75">
                    {formatVersionTime(version.createdAt)}
                  </span>
                </span>
                {isCurrent ? (
                  <Check size={14} aria-hidden="true" className="shrink-0" />
                ) : (
                  <span className="shrink-0 text-[11px] underline">Revert</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
