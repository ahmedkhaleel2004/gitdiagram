"use client";

import { useEffect, useId, useState, type MouseEvent } from "react";
import { ArrowUpRight, SquarePen } from "lucide-react";
import { mermaidSaveUrl } from "~/features/diagram/mermaid-chart";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import styles from "./workspace.module.css";

const DESTINATION = "Opens Mermaid Chart, which may ask you to sign in";

/**
 * Saves the diagram into Mermaid Chart in a new tab.
 */
export function EditInMermaid({
  repository,
  diagram,
  isPublic = false,
  disabled = false,
}: {
  repository: string;
  diagram: string;
  isPublic?: boolean;
  disabled?: boolean;
}) {
  const descriptionId = useId();
  // Built ahead of the click: a link opened after an await can be blocked
  // as a popup, and the deflate takes a few milliseconds.
  const [link, setLink] = useState<{
    diagram: string;
    repository: string;
    href: string;
  } | null>(null);
  useEffect(() => {
    let current = true;
    mermaidSaveUrl(diagram, repository).then(
      (href) => {
        if (current) setLink({ diagram, repository, href });
      },
      (error: unknown) => {
        console.error("Edit in Mermaid link failed", error);
      },
    );
    return () => {
      current = false;
    };
  }, [diagram, repository]);

  const href =
    link?.diagram === diagram && link.repository === repository
      ? link.href
      : undefined;
  const ready = Boolean(href) && !disabled;
  const props = {
    href: ready ? href : undefined,
    target: "_blank",
    rel: isPublic ? "noopener" : "noopener noreferrer",
    "aria-disabled": !ready || undefined,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (!ready) {
        event.preventDefault();
        return;
      }
      captureAnalyticsEvent("edit_in_mermaid_clicked", {
        repository: isPublic ? repository : null,
      });
    },
  };

  // The save URL contains the whole diagram. Keep it out of replay and autocapture.
  return (
    <>
      <a
        {...props}
        className={`${styles.actionButton} ${styles.editInMermaid} ph-no-capture`}
        aria-describedby={descriptionId}
      >
        <SquarePen size={13} aria-hidden="true" /> Edit in Mermaid
        <ArrowUpRight
          size={13}
          className={styles.external}
          aria-hidden="true"
        />
      </a>
      <span id={descriptionId} className="sr-only">
        {DESTINATION}.
      </span>
    </>
  );
}
