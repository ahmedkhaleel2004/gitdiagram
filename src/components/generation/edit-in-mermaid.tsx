"use client";

import { useEffect, useId, useState, type MouseEvent } from "react";
import { ArrowUpRight, SquarePen } from "lucide-react";
import { mermaidSaveUrl } from "~/features/diagram/mermaid-chart";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "~/components/ui/tooltip";
import styles from "./workspace.module.css";

const DESTINATION = "Opens Mermaid Chart, which may ask you to sign in";

/**
 * Saves the diagram into Mermaid Chart (the Mermaid Chart button test). Says
 * where it goes before the click: a key with a tooltip, or a row in the
 * phone's More menu with the same words under its name.
 */
export function EditInMermaid({
  repository,
  diagram,
  disabled = false,
  variant = "key",
}: {
  repository: string;
  diagram: string;
  disabled?: boolean;
  variant?: "key" | "row";
}) {
  const descriptionId = useId();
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
  const props = {
    href: ready ? href : undefined,
    target: "_blank",
    rel: "noopener",
    "aria-disabled": disabled || undefined,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (!ready) {
        event.preventDefault();
        return;
      }
      captureAnalyticsEvent("edit_in_mermaid_clicked", { repository });
    },
  };

  if (variant === "row") {
    return (
      <a
        {...props}
        className={styles.menuRow}
        aria-label="Edit in Mermaid"
        aria-describedby={descriptionId}
      >
        <SquarePen size={16} aria-hidden="true" />
        <span className={styles.menuRowText}>
          <span>Edit in Mermaid</span>
          <small id={descriptionId}>{DESTINATION}.</small>
        </span>
        <ArrowUpRight
          size={15}
          className={styles.menuRowEnd}
          aria-hidden="true"
        />
      </a>
    );
  }

  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            {...props}
            className={`${styles.actionButton} ${styles.editInMermaid}`}
          >
            <SquarePen size={13} aria-hidden="true" /> Edit in Mermaid
            <ArrowUpRight
              size={13}
              className={styles.external}
              aria-hidden="true"
            />
          </a>
        </TooltipTrigger>
        <TooltipContent className={styles.exportTooltip} sideOffset={8}>
          {DESTINATION}.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
