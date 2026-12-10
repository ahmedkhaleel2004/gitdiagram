"use client";

import Link from "next/link";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  type ComponentProps,
  type FocusEvent,
  type PointerEvent,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";

/*
 * Pages load the moment someone shows they mean to open them, not when they
 * click: a mouse resting on a link a beat, a finger touching it, a keyboard
 * landing on it. A pointer passing over a list fetches nothing, and nothing
 * is fetched just for being on screen (lists of repositories would fetch
 * every row; docs/operations/traffic-protection.md). By the click the page
 * is usually here, so opening it is instant.
 */

/** How long a mouse rests on a link before its page is fetched. */
const HOVER_DWELL_MS = 60;

export type IntentHandlers = {
  onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onPointerDown: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
};

/**
 * Fetches a page's full route ahead of a click. Outside the app router (a
 * test, an isolated render) it does nothing.
 */
export function usePrefetchPage(): (href: string) => void {
  const router = useContext(AppRouterContext);
  return useCallback(
    (href: string) => router?.prefetch(href, { kind: "full" }),
    [router],
  );
}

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
 * Fetches pages almost every visit opens next (the site's main sections, the
 * home examples) once the browser is idle, so opening one is instant. Not on
 * a connection the browser reports as slow or saving data.
 */
export function usePrefetchWhenIdle(paths: readonly string[]): void {
  const prefetchPage = usePrefetchPage();
  const key = paths.join("\n");
  useEffect(() => {
    if (connectionIsCostly()) return;
    const fetchAll = () => {
      for (const path of key.split("\n")) if (path) prefetchPage(path);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(fetchAll, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(fetchAll, 1500);
    return () => clearTimeout(id);
  }, [key, prefetchPage]);
}

/** Handlers that fetch a link's page on intent: `intent(href)` on any link. */
export function usePrefetchOnIntent(
  dwellMs = HOVER_DWELL_MS,
): (href: string) => IntentHandlers {
  const prefetchPage = usePrefetchPage();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return useCallback(
    (href: string) => {
      const prefetch = () => {
        window.clearTimeout(timer.current);
        prefetchPage(href);
      };
      return {
        onPointerEnter: (event) => {
          if (event.pointerType !== "mouse") return;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(prefetch, dwellMs);
        },
        onPointerLeave: () => window.clearTimeout(timer.current),
        onPointerDown: prefetch,
        onFocus: (event) => {
          if (event.currentTarget.matches(":focus-visible")) prefetch();
        },
      };
    },
    [prefetchPage, dwellMs],
  );
}

type IntentLinkProps = Omit<
  ComponentProps<typeof Link>,
  "href" | "prefetch"
> & {
  href: string;
  /**
   * How long a mouse rests before the page is fetched. Long lists use the
   * hover preview's own pause, so a pointer sweeping the rows fetches
   * little (the site limits requests per address).
   */
  dwellMs?: number;
};

/** A `<Link>` that fetches its page on intent instead of on sight. */
export function IntentLink({
  href,
  dwellMs,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  ...props
}: IntentLinkProps) {
  const intent = usePrefetchOnIntent(dwellMs)(href);
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onPointerEnter={(event) => {
        intent.onPointerEnter(event);
        onPointerEnter?.(event);
      }}
      onPointerLeave={(event) => {
        intent.onPointerLeave();
        onPointerLeave?.(event);
      }}
      onPointerDown={(event) => {
        intent.onPointerDown();
        onPointerDown?.(event);
      }}
      onFocus={(event) => {
        intent.onFocus(event);
        onFocus?.(event);
      }}
    />
  );
}
