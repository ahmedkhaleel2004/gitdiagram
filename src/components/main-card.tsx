"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { parseGitHubRepoUrl } from "~/features/diagram/github-url";
import { HOME_EXAMPLES } from "~/features/home/examples";
import { usePrefetchOnIntent, usePrefetchPage } from "~/components/intent-link";
import { SponsorSlot } from "~/components/sponsor-slot";
import {
  clearRecentDiagrams,
  useRecentDiagrams,
} from "~/features/recent/recent-diagrams";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import { cn } from "~/lib/utils";

import styles from "./main-card.module.css";

// The field narrows with the screen; so does its placeholder.
const PLACEHOLDERS = [
  { query: "(max-width: 430px)", text: "owner/repo or URL" },
];
const WIDE_PLACEHOLDER = "GitHub URL or owner/repo";
/** What the field takes, with an example. */
const INVALID_REPOSITORY =
  "Use owner/repo, like fastapi/fastapi, or paste a GitHub link.";
const canMatch = () => typeof window.matchMedia === "function";
const subscribeWidth = (onChange: () => void) => {
  if (!canMatch()) return () => undefined;
  const queries = PLACEHOLDERS.map(({ query }) => window.matchMedia(query));
  for (const query of queries) query.addEventListener("change", onChange);
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange);
  };
};
const placeholderNow = () =>
  (canMatch() &&
    PLACEHOLDERS.find(({ query }) => window.matchMedia(query).matches)?.text) ||
  WIDE_PLACEHOLDER;

/** "Opens": shown on touch, and on a pointer's hover. */
function ChipArrow() {
  return (
    <svg
      className={styles.chipArrow}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 6h7M6.5 3l3 3-3 3" />
    </svg>
  );
}

interface MainCardProps {
  /** Show the sponsor line under the examples (pages that place it
   *  themselves, like the home page, pass false). */
  sponsor?: boolean;
  /** The example whose diagram is on show: its LED is lit. */
  activeExample?: string | null;
  /** Pointing at (or tabbing to) an example: show its diagram. */
  onExamplePreview?: (path: string) => void;
  /** The "change github to gitdiagram" tip under the field. */
  hint?: boolean;
  /** The field's name over it. Pages whose placeholder and words already
   *  say what goes in (the home page) keep it for screen readers only. */
  label?: boolean;
}

/**
 * The repository form: the milled field and its key, the example
 * repositories and, once this browser has opened some, its recent public
 * diagrams.
 */
export default function MainCard({
  sponsor = true,
  activeExample = null,
  onExamplePreview,
  hint = true,
  label = true,
}: MainCardProps) {
  const [repoUrl, setRepoUrl] = useState("");
  const recent = useRecentDiagrams();
  const [error, setError] = useState("");
  const router = useRouter();
  const placeholder = useSyncExternalStore(
    subscribeWidth,
    placeholderNow,
    // Before the page knows its width: the shortest, which fits any field.
    () => PLACEHOLDERS[0]!.text,
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    const parsed = parseGitHubRepoUrl(repoUrl);
    if (!parsed) {
      setError(INVALID_REPOSITORY);
      return;
    }

    const { username, repo } = parsed;
    const sanitizedUsername = encodeURIComponent(username);
    const sanitizedRepo = encodeURIComponent(repo);
    router.push(`/${sanitizedUsername}/${sanitizedRepo}`);
  };

  const intent = usePrefetchOnIntent();
  const prefetchPage = usePrefetchPage();
  // The examples are a tap away from most first visits: their pages are
  // fetched once the browser is idle, so opening one is instant (not on a
  // connection the browser reports as slow or saving data).
  useEffect(() => {
    const connection = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    if (connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? ""))
      return;
    const fetchExamples = () => {
      for (const { path } of HOME_EXAMPLES) prefetchPage(path);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(fetchExamples, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(fetchExamples, 1500);
    return () => clearTimeout(id);
  }, [prefetchPage]);

  // Real links, so search engines follow them to the diagrams; a plain
  // click still navigates in the app, a new-tab click opens a tab.
  const openInApp = (repoPath: string, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    router.push(repoPath);
  };

  return (
    <div
      className={styles.card}
      // Pages that set the form tight (the home slab) make room for it.
      data-recent={recent.length > 1 || undefined}
    >
      <form onSubmit={handleSubmit}>
        <label
          htmlFor="repository-input"
          className={label ? cn("e6-kicker", styles.label) : "sr-only"}
        >
          GitHub repository
        </label>
        <div
          className={cn("e6-well", styles.well)}
          data-invalid={Boolean(error)}
        >
          <input
            id="repository-input"
            className={cn("e6-input", styles.input)}
            placeholder={placeholder}
            value={repoUrl}
            onChange={(e) => {
              setRepoUrl(e.target.value);
              // A complaint about what was there goes once it changes.
              if (error) setError("");
            }}
            aria-describedby={error ? "repository-input-error" : undefined}
            aria-invalid={Boolean(error)}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            required
          />
          <button type="submit" className={cn("e6-key", styles.key)}>
            <span className={styles.keyLabel}>Diagram</span>
            {/* Shown while the field has focus: Enter submits it. */}
            <kbd aria-hidden="true">↵</kbd>
          </button>
        </div>
      </form>

      {error ? (
        <p
          id="repository-input-error"
          className={cn("status-message", styles.error)}
          role="alert"
        >
          {error}
        </p>
      ) : (
        hint && (
          <p className={styles.hint}>
            Or change{" "}
            <code>
              git<em>hub</em>
            </code>{" "}
            to{" "}
            <code>
              git<em>diagram</em>
            </code>{" "}
            in any GitHub URL.
          </p>
        )
      )}

      <div className={styles.row} role="group" aria-label="Examples">
        <span className={cn("e6-kicker", styles.rowLabel)} aria-hidden="true">
          Try
        </span>
        <div className={styles.chips}>
          {HOME_EXAMPLES.map(({ name, path }) => (
            <a
              key={path}
              href={path}
              className={cn("e6-key-quiet", styles.chip)}
              data-active={activeExample === path || undefined}
              {...intent(path)}
              onClick={(e) => openInApp(path, e)}
              onPointerEnter={(e) => {
                intent(path).onPointerEnter(e);
                if (e.pointerType !== "touch") onExamplePreview?.(path);
              }}
              onFocus={(e) => {
                intent(path).onFocus(e);
                if (e.currentTarget.matches(":focus-visible"))
                  onExamplePreview?.(path);
              }}
            >
              <span className={styles.chipName}>{name}</span>
              <ChipArrow />
            </a>
          ))}
        </div>
      </div>

      {/* One entry is usually the page just left: the row earns its place
          from two. */}
      {recent.length > 1 && (
        <div className={cn(styles.row, styles.recent)}>
          <span className={cn("e6-kicker", styles.rowLabel)}>Recent</span>
          <div className={styles.chips}>
            {recent.slice(0, 2).map((entry, index) => {
              const name = `${entry.owner}/${entry.repo}`;
              return (
                <a
                  key={name}
                  href={`/${entry.owner}/${entry.repo}`}
                  title={name}
                  aria-label={name}
                  // The last two, whole, on one line.
                  className={cn("e6-key-quiet", styles.chip, styles.recentChip)}
                  {...intent(`/${entry.owner}/${entry.repo}`)}
                  onClick={(e) => {
                    captureAnalyticsEvent("recent_diagram_clicked", {
                      repository: name,
                      position: index,
                    });
                    openInApp(`/${entry.owner}/${entry.repo}`, e);
                  }}
                >
                  <span className={styles.chipName}>
                    <span className={styles.chipOwner}>{entry.owner}/</span>
                    {entry.repo}
                  </span>
                  <ChipArrow />
                </a>
              );
            })}
          </div>
          <button
            type="button"
            title="Clear recent diagrams"
            aria-label="Clear recent diagrams"
            className={cn("e6-focus", styles.clear)}
            onClick={clearRecentDiagrams}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}

      {sponsor && <SponsorSlot surface="home" className={styles.sponsor} />}
    </div>
  );
}
