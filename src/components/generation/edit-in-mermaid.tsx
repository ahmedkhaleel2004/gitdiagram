"use client";

import { useEffect, useState } from "react";
import { SquarePen } from "lucide-react";
import { mermaidSaveUrl } from "~/features/diagram/mermaid-chart";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import styles from "./workspace.module.css";

/** Saves the diagram into Mermaid Chart (the Mermaid Chart button test). */
export function EditInMermaid({
  repository,
  diagram,
  disabled = false,
}: {
  repository: string;
  diagram: string;
  disabled?: boolean;
}) {
  // Built ahead of the click: a link opened after an await can be blocked
  // as a popup, and the deflate takes a few milliseconds.
  const [link, setLink] = useState<{ diagram: string; href: string } | null>(
    null,
  );
  useEffect(() => {
    let current = true;
    mermaidSaveUrl(diagram, repository).then(
      (href) => {
        if (current) setLink({ diagram, href });
      },
      (error: unknown) => {
        console.error("Edit in Mermaid link failed", error);
      },
    );
    return () => {
      current = false;
    };
  }, [diagram, repository]);

  const href = link?.diagram === diagram ? link.href : undefined;
  const ready = Boolean(href) && !disabled;
  return (
    <a
      className={`${styles.actionButton} ${styles.editInMermaid}`}
      href={ready ? href : undefined}
      target="_blank"
      rel="noopener"
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        if (!ready) {
          event.preventDefault();
          return;
        }
        captureAnalyticsEvent("edit_in_mermaid_clicked", { repository });
      }}
    >
      <SquarePen size={13} aria-hidden="true" /> Edit in Mermaid
    </a>
  );
}
