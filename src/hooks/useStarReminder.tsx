"use client";

import { useEffect } from "react";
import { toast } from "sonner";

import { ANALYTICS_EVENT } from "~/lib/analytics-event";
import { GITHUB_REPO_URL } from "~/lib/site";

const SHOWN_KEY = "hasShownStarReminder";
/** Time on a repository page (while it is on screen) that counts as a win. */
const READING_MS = 60_000;
/** A short beat after the win, so the toast never lands on the click. */
const AFTER_WIN_MS = 1_200;

/** The diagram open full screen (mermaid-diagram.tsx). */
const FULL_SCREEN_VIEWER = '[data-expanded][aria-modal="true"]';

/** A file opened from the diagram: a link into the repository's files. */
const FILE_LINK = /^https:\/\/github\.com\/[^/]+\/[^/]+\/(blob|tree)\//;

function alreadyShown() {
  try {
    return Boolean(localStorage.getItem(SHOWN_KEY));
  } catch {
    return true;
  }
}

/**
 * Asks for a GitHub star once, and only after GitDiagram has been useful:
 * a file opened from the diagram, a diagram exported or copied, or a
 * minute spent reading a repository page. Never on page load.
 */
export function useStarReminder() {
  useEffect(() => {
    if (alreadyShown()) return;
    let shown = false;
    let pending = 0;

    // Never over the full-screen diagram: wait until it is closed.
    let waitForViewer: MutationObserver | null = null;
    const show = () => {
      if (shown || alreadyShown()) return;
      if (document.querySelector(FULL_SCREEN_VIEWER)) {
        if (waitForViewer) return;
        waitForViewer = new MutationObserver(() => {
          if (document.querySelector(FULL_SCREEN_VIEWER)) return;
          waitForViewer?.disconnect();
          waitForViewer = null;
          pending = window.setTimeout(show, AFTER_WIN_MS);
        });
        waitForViewer.observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ["data-expanded"],
          childList: true,
        });
        return;
      }
      shown = true;
      try {
        localStorage.setItem(SHOWN_KEY, "true");
      } catch {
        // Private mode: it may show again on another visit, never twice here.
      }
      toast("Enjoying GitDiagram?", {
        className: "star-reminder-toast",
        action: {
          label: "Star ★",
          onClick: () => window.open(GITHUB_REPO_URL, "_blank"),
        },
        duration: 8000,
        dismissible: true,
        closeButton: true,
      });
      cleanup();
    };
    const win = () => {
      if (shown || pending) return;
      pending = window.setTimeout(show, AFTER_WIN_MS);
    };

    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (link && FILE_LINK.test((link as HTMLAnchorElement).href)) win();
    };
    const onEvent = (event: Event) => {
      const name = (event as CustomEvent<{ name: string }>).detail?.name;
      if (name === "diagram_shared") win();
    };

    // The reading minute counts only while the page is on screen.
    let readFor = 0;
    let since = document.visibilityState === "visible" ? Date.now() : 0;
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      if (since) timer = window.setTimeout(win, READING_MS - readFor);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        since = Date.now();
      } else if (since) {
        readFor += Date.now() - since;
        since = 0;
      }
      schedule();
    };

    function cleanup() {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(ANALYTICS_EVENT, onEvent);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(timer);
    }

    document.addEventListener("click", onClick, true);
    window.addEventListener(ANALYTICS_EVENT, onEvent);
    document.addEventListener("visibilitychange", onVisibility);
    schedule();
    return () => {
      cleanup();
      waitForViewer?.disconnect();
      window.clearTimeout(pending);
    };
  }, []);
}
