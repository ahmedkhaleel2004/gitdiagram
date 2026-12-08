"use client";

import { Suspense, use, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { BrandMark } from "~/components/e6/brand-mark";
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

const loadApiKeyDialog = () =>
  import("./api-key-dialog").then((module) => module.ApiKeyDialog);
const loadPrivateReposDialog = () =>
  import("./private-repos-dialog").then((module) => module.PrivateReposDialog);

const ApiKeyDialog = dynamic(loadApiKeyDialog, { ssr: false });
const PrivateReposDialog = dynamic(loadPrivateReposDialog, { ssr: false });

interface HeaderClientProps {
  starCount: Promise<number | null>;
}

function formatStarCount(count: number) {
  return formatCompact(count).toLowerCase();
}

function StarCount({ starCount }: HeaderClientProps) {
  const count = use(starCount);
  if (count === null) return <span>GitHub</span>;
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

  // The page stays put behind the open menu (and its ✕ stays in view).
  useScrollLock(isMenuOpen);

  const closeMenu = () => setIsMenuOpen(false);
  // The section a page belongs to: /videos/... is Videos, /reels too on
  // wide screens (they have no link of their own there).
  // A repository's watch page (/owner/repo/video) is Videos too.
  const isCurrent = (href: string, also: string[] = []) =>
    (href === "/videos" && /^\/[^/]+\/[^/]+\/video\/?$/.test(pathname)) ||
    [href, ...also].some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );

  return (
    <header className={styles.nav}>
      <Link href="/" className={cn(styles.brand, "e6-focus")}>
        <BrandMark className={styles.mark} />
        GitDiagram
      </Link>

      <nav className={styles.links} aria-label="Site">
        <Link
          href="/browse"
          prefetch={false}
          aria-current={isCurrent("/browse") ? "page" : undefined}
        >
          Browse
        </Link>
        {VIDEOS_ENABLED && (
          <Link
            href="/videos"
            aria-current={isCurrent("/videos", ["/reels"]) ? "page" : undefined}
          >
            Videos
            {/* While explainer videos are new, their page carries a badge. */}
            <NewBadge />
          </Link>
        )}
        <button
          type="button"
          onFocus={() => void loadPrivateReposDialog()}
          onPointerEnter={() => void loadPrivateReposDialog()}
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
          onFocus={() => void loadApiKeyDialog()}
          onPointerEnter={() => void loadApiKeyDialog()}
          onClick={(event) =>
            openFrom(event.currentTarget, () => setIsApiKeyDialogOpen(true))
          }
        >
          API key
        </button>
      </nav>

      <div className={styles.right}>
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
        <button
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
            <Link
              href="/browse"
              prefetch={false}
              onClick={closeMenu}
              aria-current={isCurrent("/browse") ? "page" : undefined}
            >
              Browse
            </Link>
            {VIDEOS_ENABLED && (
              <Link
                href="/videos"
                onClick={closeMenu}
                aria-current={isCurrent("/videos") ? "page" : undefined}
              >
                Videos
                <NewBadge />
              </Link>
            )}
            {VIDEOS_ENABLED && (
              <Link
                href="/reels"
                prefetch={false}
                onClick={closeMenu}
                aria-current={isCurrent("/reels") ? "page" : undefined}
              >
                Reels
              </Link>
            )}
            <button
              type="button"
              onFocus={() => void loadPrivateReposDialog()}
              onPointerEnter={() => void loadPrivateReposDialog()}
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
              onFocus={() => void loadApiKeyDialog()}
              onPointerEnter={() => void loadApiKeyDialog()}
              onClick={() => {
                openFrom(menuButtonRef.current, () =>
                  setIsApiKeyDialogOpen(true),
                );
                closeMenu();
              }}
            >
              API key
            </button>
            {/* The header's rocker hides on the smallest phones; there it
                lives here instead, so it shows once either way. */}
            <ThemeToggle variant="row" className={styles.menuTheme} />
          </nav>
          <nav className={styles.menuQuiet} aria-label="About GitDiagram">
            {[
              ["/about", "About"],
              ["/support", "Support"],
              ["/privacy", "Privacy"],
            ].map(([href, label]) => (
              <Link
                key={href}
                href={href!}
                prefetch={false}
                onClick={closeMenu}
                aria-current={isCurrent(href!) ? "page" : undefined}
              >
                {label}
              </Link>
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
