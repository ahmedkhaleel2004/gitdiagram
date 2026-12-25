"use client";

import { Suspense, use, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

import { readyLazy } from "~/components/ready-lazy";
import { IntentLink, usePrefetchPage } from "~/components/intent-link";
import { BrandMark } from "~/components/e6/brand-mark";
import { useScrimKey } from "~/components/e6/scrim";
import { GitHubIcon } from "~/components/icons/github-icon";
import { useScrollLock } from "~/components/ui/scroll-lock";
import { useGitHubConnectResult } from "~/hooks/use-github-connect-result";
import { formatCompact } from "~/lib/format";
import { GITHUB_REPO_URL } from "~/lib/site";
import { cn } from "~/lib/utils";
import { VIDEOS_ENABLED } from "~/lib/video-flag";

import styles from "./header.module.css";
import { NewBadge } from "./new-badge";
import { ThemeToggle } from "./theme-toggle";

// Where header.module.css takes the phone menu and its button away.
const WIDE = "(min-width: 761px)";

const loadApiKeyDialog = () =>
  import("./api-key-dialog").then((module) => module.ApiKeyDialog);
const loadPrivateReposDialog = () =>
  import("./private-repos-dialog").then((module) => module.PrivateReposDialog);

const ApiKeyDialog = readyLazy(loadApiKeyDialog, "ApiKeyDialog");
const PrivateReposDialog = readyLazy(
  loadPrivateReposDialog,
  "PrivateReposDialog",
);

interface HeaderClientProps {
  starCount: Promise<number | null>;
}

function formatStarCount(count: number) {
  return formatCompact(count).toLowerCase();
}

function StarCount({
  starCount,
  bare = false,
}: HeaderClientProps & { bare?: boolean }) {
  const count = use(starCount);
  if (count === null) return bare ? null : <span>GitHub</span>;
  return (
    <span>
      <span aria-hidden="true">★ </span>
      <b>{formatStarCount(count)}</b>
      <span className="sr-only"> stars</span>
    </span>
  );
}

export function HeaderClient({ starCount }: HeaderClientProps) {
  const pathname = usePathname();
  const [isPrivateReposDialogOpen, setIsPrivateReposDialogOpen] =
    useState(false);
  const [isApiKeyDialogOpen, setIsApiKeyDialogOpen] = useState(false);
  const [connectResult, dismissConnectResult] = useGitHubConnectResult("menu");
  // Back from a GitHub sign-in started here: reopen the dialog, which shows
  // the connected account or why the sign-in did not finish.
  useEffect(() => {
    if (connectResult) setIsPrivateReposDialogOpen(true);
  }, [connectResult]);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const scrimKey = useScrimKey();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // What opened a dialog gets focus back when it closes (a menu item is
  // gone by then, so it hands that to ☰).
  const openerRef = useRef<HTMLElement | null>(null);
  const openFrom = (opener: HTMLElement | null, open: () => void) => {
    openerRef.current = opener;
    opener?.focus({ preventScroll: true });
    open();
  };
  const returnFocus = () => {
    const opener = openerRef.current;
    openerRef.current = null;
    // After Radix has put focus back where it found it.
    window.setTimeout(() => opener?.focus({ preventScroll: true }), 0);
  };

  // Escape closes the menu and hands focus back to ☰; opening it moves focus
  // to its first item.
  useEffect(() => {
    if (!isMenuOpen) return;
    menuRef.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setIsMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isMenuOpen]);

  // A phone turned on its side can be wide enough to lose the menu and its ✕:
  // close it, or the page behind stays pinned with nothing to free it.
  useEffect(() => {
    if (!isMenuOpen) return;
    const wide = window.matchMedia?.(WIDE);
    const onChange = () => {
      if (wide.matches) setIsMenuOpen(false);
    };
    wide?.addEventListener("change", onChange);
    return () => wide?.removeEventListener("change", onChange);
  }, [isMenuOpen]);

  // The page stays put behind the open menu (and its ✕ stays in view).
  useScrollLock(isMenuOpen);

  const closeMenu = () => setIsMenuOpen(false);
  // Opening the phone menu is the first sign of intent on touch screens.
  const prefetchPage = usePrefetchPage();
  useEffect(() => {
    if (!isMenuOpen) return;
    if (pathname !== "/") prefetchPage("/");
    if (pathname !== "/browse") prefetchPage("/browse");
    if (VIDEOS_ENABLED && pathname !== "/videos") prefetchPage("/videos");
  }, [isMenuOpen, pathname, prefetchPage]);
  // The section a page belongs to: /videos/... is Videos, and so is /reels
  // (reached from the Videos and Browse tabs, on every screen).
  // A repository's watch page (/owner/repo/video) is Videos too.
  const isCurrent = (href: string, also: string[] = []) =>
    (href === "/videos" && /^\/[^/]+\/[^/]+\/video\/?$/.test(pathname)) ||
    [href, ...also].some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );

  return (
    <header className={styles.nav}>
      <IntentLink href="/" className={cn(styles.brand, "e6-focus")}>
        <BrandMark className={styles.mark} />
        GitDiagram
      </IntentLink>

      <nav className={styles.links} aria-label="Site">
        <IntentLink
          href="/browse"
          aria-current={isCurrent("/browse") ? "page" : undefined}
        >
          <span className={styles.linkText}>Browse</span>
        </IntentLink>
        {VIDEOS_ENABLED && (
          <IntentLink
            href="/videos"
            aria-current={isCurrent("/videos", ["/reels"]) ? "page" : undefined}
          >
            <span className={styles.linkText}>Videos</span>
            {/* While explainer videos are new, their page carries a badge. */}
            <NewBadge />
          </IntentLink>
        )}
        <button
          type="button"
          onFocus={() => void PrivateReposDialog.preload()}
          onPointerEnter={() => void PrivateReposDialog.preload()}
          onClick={(event) =>
            openFrom(event.currentTarget, () =>
              setIsPrivateReposDialogOpen(true),
            )
          }
        >
          Private repos
        </button>
        <button
          type="button"
          onFocus={() => void ApiKeyDialog.preload()}
          onPointerEnter={() => void ApiKeyDialog.preload()}
          onClick={(event) =>
            openFrom(event.currentTarget, () => setIsApiKeyDialogOpen(true))
          }
        >
          OpenAI key
        </button>
      </nav>

      <div className={styles.right}>
        {/* Phones: Browse keeps a place in the bar beside the stars. */}
        <IntentLink
          href="/browse"
          className={cn(styles.phoneBrowse, "e6-focus")}
          aria-current={isCurrent("/browse") ? "page" : undefined}
        >
          <span className={styles.linkText}>Browse</span>
        </IntentLink>
        <a
          href={GITHUB_REPO_URL}
          className={cn("e6-key-quiet", styles.star)}
          aria-label="GitDiagram on GitHub"
        >
          <GitHubIcon className={styles.starIcon} aria-hidden="true" />
          <Suspense fallback={<span>GitHub</span>}>
            <StarCount starCount={starCount} />
          </Suspense>
        </a>
        <ThemeToggle className={styles.switch} />
        <button
          ref={menuButtonRef}
          type="button"
          onClick={() => setIsMenuOpen((open) => !open)}
          aria-expanded={isMenuOpen}
          aria-controls="mobile-site-menu"
          aria-label={isMenuOpen ? "Close menu" : "Menu"}
          className={cn(styles.menuButton, "e6-focus")}
          data-open={isMenuOpen}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path className={styles.menuTop} d="M3 6h12" />
            <path className={styles.menuBottom} d="M3 12h12" />
          </svg>
        </button>
      </div>

      <div
        data-state={isMenuOpen ? "open" : "closed"}
        data-e6-scrim="menu"
        aria-hidden={!isMenuOpen}
        className={cn("mobile-menu-layer", styles.menuLayer)}
      >
        {/* The blur on its own layer under the dim: Safari tints its bars
            from the coloured one only if that one blurs nothing. */}
        <div
          aria-hidden="true"
          className={cn("mobile-menu-overlay", styles.menuBlur)}
        />
        <button
          key={scrimKey}
          type="button"
          aria-label="Close menu"
          tabIndex={-1}
          onClick={closeMenu}
          className={cn("mobile-menu-overlay", styles.menuOverlay)}
        />
        <div
          ref={menuRef}
          id="mobile-site-menu"
          inert={!isMenuOpen}
          className={cn("mobile-menu-panel", styles.menuPanel)}
          // Focus that leaves the menu (Tab past its end, or anywhere else)
          // closes it; ☰ itself is part of it.
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (
              next &&
              !menuRef.current?.contains(next) &&
              next !== menuButtonRef.current
            )
              closeMenu();
          }}
        >
          <nav className={styles.menuList} aria-label="Menu">
            <IntentLink
              href="/"
              onClick={closeMenu}
              aria-current={pathname === "/" ? "page" : undefined}
            >
              Home
            </IntentLink>
            <IntentLink
              href="/browse"
              onClick={closeMenu}
              aria-current={isCurrent("/browse") ? "page" : undefined}
            >
              Browse
            </IntentLink>
            {VIDEOS_ENABLED && (
              <IntentLink
                href="/videos"
                onClick={closeMenu}
                aria-current={isCurrent("/videos") ? "page" : undefined}
              >
                Videos
                <NewBadge />
              </IntentLink>
            )}
            <button
              type="button"
              onFocus={() => void PrivateReposDialog.preload()}
              onPointerEnter={() => void PrivateReposDialog.preload()}
              onClick={() => {
                openFrom(menuButtonRef.current, () =>
                  setIsPrivateReposDialogOpen(true),
                );
                closeMenu();
              }}
            >
              Private repos
            </button>
            <button
              type="button"
              onFocus={() => void ApiKeyDialog.preload()}
              onPointerEnter={() => void ApiKeyDialog.preload()}
              onClick={() => {
                openFrom(menuButtonRef.current, () =>
                  setIsApiKeyDialogOpen(true),
                );
                closeMenu();
              }}
            >
              OpenAI key
            </button>
            {/* Phones keep the header to the name, the stars and ☰: the
                light switch lives here instead, so it shows once. */}
            <ThemeToggle variant="row" className={styles.menuTheme} />
            {/* The stars, which the phone bar leaves out. */}
            <a
              href={GITHUB_REPO_URL}
              className={styles.menuStar}
              aria-label="GitDiagram on GitHub"
              onClick={closeMenu}
            >
              <span className={styles.menuStarName}>
                <GitHubIcon className={styles.starIcon} aria-hidden="true" />
                GitHub
              </span>
              <span className={styles.menuStarCount}>
                <Suspense fallback={null}>
                  <StarCount starCount={starCount} bare />
                </Suspense>
              </span>
            </a>
          </nav>
          <nav className={styles.menuQuiet} aria-label="About GitDiagram">
            {[
              ["/about", "About"],
              ["/support", "Support"],
              ["/privacy", "Privacy"],
              ["/terms", "Terms"],
              ["/advertise", "Advertise"],
            ].map(([href, label]) => (
              <IntentLink
                key={href}
                href={href!}
                onClick={closeMenu}
                aria-current={isCurrent(href!) ? "page" : undefined}
              >
                {label}
              </IntentLink>
            ))}
          </nav>
        </div>
      </div>

      {isPrivateReposDialogOpen ? (
        <PrivateReposDialog
          isOpen
          source="menu"
          returnTo={pathname}
          connectError={
            connectResult?.status === "failed"
              ? connectResult.reason
              : undefined
          }
          onClose={() => {
            setIsPrivateReposDialogOpen(false);
            dismissConnectResult();
            returnFocus();
          }}
        />
      ) : null}
      {isApiKeyDialogOpen ? (
        <ApiKeyDialog
          isOpen
          onClose={() => {
            setIsApiKeyDialogOpen(false);
            returnFocus();
          }}
        />
      ) : null}
    </header>
  );
}
