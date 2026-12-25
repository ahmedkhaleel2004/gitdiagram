"use client";

import { useEffect } from "react";
import { toast } from "sonner";

import { ANALYTICS_EVENT } from "~/lib/analytics-event";
import { writeStored } from "~/lib/browser-storage";
import { GITHUB_REPO_URL } from "~/lib/site";

const SHOWN_KEY = "hasShownStarReminder";
/** A short beat after the win, so the toast never lands on the click. */
const AFTER_WIN_MS = 1_200;

/** The diagram's canvas, inline or full screen (mermaid-diagram.tsx). */
const DIAGRAM_CANVAS = "[data-diagram-viewer]";

/** A file opened from the diagram: a link into the repository's files. */
const FILE_LINK = /^https:\/\/github\.com\/[^/]+\/[^/]+\/(blob|tree)\//;

/** Where the toast lands (ui/sonner.tsx): the bottom-right corner on wide
 *  screens, a strip along the bottom on phones. A little generous. */
function toastArea() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (window.matchMedia?.("(max-width: 760px)").matches)
    return { left: 0, right: width, top: height - 110, bottom: height };
  return {
    left: width - 28 - 340,
    right: width,
    top: height - 28 - 76,
    bottom: height,
  };
}

/** Whether the toast would cover any part of the diagram's canvas. */
function overCanvas() {
  const area = toastArea();
  return [...document.querySelectorAll(DIAGRAM_CANVAS)].some((canvas) => {
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    return (
      box.left < area.right &&
      box.right > area.left &&
      box.top < area.bottom &&
      box.bottom > area.top
    );
  });
}

function alreadyShown() {
  try {
    return Boolean(localStorage.getItem(SHOWN_KEY));
  } catch {
    return true;
  }
}

/**
 * Asks for a GitHub star once, and only after a finished interaction: a
 * file opened from the diagram, or a diagram exported or copied
 * (`diagram_shared`). Never on page load, never while someone is just
 * exploring, and never over the diagram: when the canvas is where the
 * toast would land (or open full screen), it waits until the page has
 * moved it out of the way.
 */
export function useStarReminder() {
  useEffect(() => {
    if (alreadyShown()) return;
    let shown = false;
    let pending = 0;
    let waiting = false;
    let frame = 0;

    const show = () => {
      pending = 0;
      if (shown || alreadyShown()) return;
      if (overCanvas()) {
        wait();
        return;
      }
      shown = true;
      // Private mode: it may show again on another visit, never twice here.
      writeStored(SHOWN_KEY, "true");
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

    // The canvas is in the way: look again whenever the page moves (a
    // scroll, a resize, the full-screen viewer closing).
    const recheck = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (overCanvas()) return;
        stopWaiting();
        if (!pending) pending = window.setTimeout(show, AFTER_WIN_MS);
      });
    };
    const viewerWatch = new MutationObserver(recheck);
    function wait() {
      if (waiting) return;
      waiting = true;
      window.addEventListener("scroll", recheck, { passive: true });
      window.addEventListener("resize", recheck);
      viewerWatch.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-expanded", "data-fullscreen"],
        childList: true,
      });
    }
    function stopWaiting() {
      if (!waiting) return;
      waiting = false;
      window.removeEventListener("scroll", recheck);
      window.removeEventListener("resize", recheck);
      viewerWatch.disconnect();
    }

    const win = () => {
      if (shown || pending || waiting) return;
      pending = window.setTimeout(show, AFTER_WIN_MS);
    };
    // Heard last, on the window: a click the diagram cancelled (the end of a
    // drag, a first tap that only picks a part) opened no file.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (link && FILE_LINK.test((link as HTMLAnchorElement).href)) win();
    };
    const onEvent = (event: Event) => {
      const name = (event as CustomEvent<{ name: string }>).detail?.name;
      if (name === "diagram_shared") win();
    };

    function cleanup() {
      window.removeEventListener("click", onClick);
      window.removeEventListener(ANALYTICS_EVENT, onEvent);
      stopWaiting();
    }

    window.addEventListener("click", onClick);
    window.addEventListener(ANALYTICS_EVENT, onEvent);
    return () => {
      cleanup();
      window.clearTimeout(pending);
      window.cancelAnimationFrame(frame);
    };
  }, []);
}
