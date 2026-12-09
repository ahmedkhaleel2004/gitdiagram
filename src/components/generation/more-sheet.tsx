"use client";

import type { ReactNode } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "~/components/ui/dialog";
import styles from "./workspace.module.css";

/**
 * The phone's More, as a sheet from the bottom edge like the site's other
 * dialogs: the page stays where it was under the dim, and the sheet drags
 * down, Escape or ✕ to close. Loaded with the first press of More.
 */
export function MoreSheet({
  open,
  onOpenChange,
  repository,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repository: string;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={styles.moreSheet} inPage>
        <div className={styles.moreSheetHead}>
          <DialogTitle className={styles.moreSheetTitle}>More</DialogTitle>
          <DialogDescription className={styles.moreSheetRepo}>
            {repository}
          </DialogDescription>
        </div>
        <div className={`${styles.controlsTheme} ${styles.moreSheetBody}`}>
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
