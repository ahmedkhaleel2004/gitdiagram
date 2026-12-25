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
  OWNER_PATTERN,
  RECENT_DIAGRAMS_STORAGE_KEY,
  REPO_PATTERN,
  useRecentDiagrams,
  type RecentDiagram,
} from "~/features/recent/recent-diagrams";
import {
  FIRST_PAINT_GLOBAL,
  firstPaint,
  firstPaintScript,
} from "~/components/main-card-first-paint";
import { useHydrated } from "~/hooks/use-hydrated";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import { cn } from "~/lib/utils";

import styles from "./main-card.module.css";

/** Whether the browser says the connection is slow or saving data. */
function connectionIsCostly(): boolean {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  return Boolean(
    connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? ""),
  );
}

/**
 * Only the home examples are fetched in advance without a gesture. They
 * bring the repository page's code with them, for any other repository too.
 */
function useWarmExamples() {
  const prefetchPage = usePrefetchPage();
  useEffect(() => {
    if (connectionIsCostly()) return;
    const fetchAll = () => {
      for (const { path } of HOME_EXAMPLES) prefetchPage(path);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(fetchAll, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(fetchAll, 1500);
    return () => clearTimeout(id);
  }, [prefetchPage]);
}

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
// Before the page knows its width: the shortest, which fits any field.
// Hydrating, the one the first-paint script already put in the field.
const placeholderAtFirstPaint = () =>
  firstPaint()?.placeholder ?? PLACEHOLDERS[0]!.text;
const NO_RECENT: readonly RecentDiagram[] = [];
const recentAtFirstPaint = () => firstPaint()?.recent ?? NO_RECENT;

const CLASSES = {
  row: cn(styles.row, styles.recent),
  rowLabel: cn("e6-kicker", styles.rowLabel),
  chips: styles.chips!,
  chip: cn("e6-key-quiet", styles.chip, styles.recentChip),
  chipName: styles.chipName!,
  chipOwner: styles.chipOwner!,
  chipArrow: styles.chipArrow!,
  clear: cn("e6-focus", styles.clear),
};
const CLEAR_LABEL = "Clear recent diagrams";
/** lucide's X, as it renders (main-card-first-paint.test.tsx checks). */
const CLEAR_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>';
const FIRST_PAINT_SCRIPT = firstPaintScript({
  global: FIRST_PAINT_GLOBAL,
  storageKey: RECENT_DIAGRAMS_STORAGE_KEY,
  ownerPattern: OWNER_PATTERN.source,
  repoPattern: REPO_PATTERN.source,
  placeholders: PLACEHOLDERS.map(({ query, text }) => [query, text] as const),
  widePlaceholder: WIDE_PLACEHOLDER,
  classes: CLASSES,
  clearLabel: CLEAR_LABEL,
  clearIcon: CLEAR_ICON,
});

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
  const recent = useRecentDiagrams(recentAtFirstPaint);
  // The first-paint script is in the server's HTML only.
  const hydrated = useHydrated();
  const [error, setError] = useState("");
  const router = useRouter();
  const placeholder = useSyncExternalStore(
    subscribeWidth,
    placeholderNow,
    placeholderAtFirstPaint,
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
  // The examples are a tap away from most first visits: fetched once the
  // browser is idle, so opening one is instant.
  useWarmExamples();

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
        // Keyed apart: reused for one another, their words would be taken out
        // one by one, and a page the browser translates (Google Translate
        // moves every text into <font>) has none where React left them.
        <p
          key="error"
          id="repository-input-error"
          className={cn("status-message", styles.error)}
          role="alert"
        >
          {error}
        </p>
      ) : (
        hint && (
          <p key="hint" className={styles.hint}>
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
              data-on-show={activeExample === path || undefined}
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
        <div className={CLASSES.row}>
          <span className={CLASSES.rowLabel}>Recent</span>
          <div className={CLASSES.chips}>
            {recent.slice(0, 2).map((entry, index) => {
              const name = `${entry.owner}/${entry.repo}`;
              return (
                <a
                  key={name}
                  href={`/${entry.owner}/${entry.repo}`}
                  title={name}
                  aria-label={name}
                  // The last two, whole, on one line.
                  className={CLASSES.chip}
                  {...intent(`/${entry.owner}/${entry.repo}`)}
                  onClick={(e) => {
                    captureAnalyticsEvent("recent_diagram_clicked", {
                      repository: name,
                      position: index,
                    });
                    openInApp(`/${entry.owner}/${entry.repo}`, e);
                  }}
                >
                  {/* The first-paint script draws the same text nodes. */}
                  <span className={CLASSES.chipName}>
                    <span className={CLASSES.chipOwner}>{entry.owner}/</span>
                    {entry.repo}
                  </span>
                  <ChipArrow />
                </a>
              );
            })}
          </div>
          <button
            type="button"
            title={CLEAR_LABEL}
            aria-label={CLEAR_LABEL}
            className={CLASSES.clear}
            onClick={clearRecentDiagrams}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Sets the placeholder and draws the recent row before the first
          paint (main-card-first-paint.ts); gone once the page hydrates. */}
      {!hydrated && (
        <script dangerouslySetInnerHTML={{ __html: FIRST_PAINT_SCRIPT }} />
      )}

      {sponsor && <SponsorSlot surface="home" className={styles.sponsor} />}
    </div>
  );
}
