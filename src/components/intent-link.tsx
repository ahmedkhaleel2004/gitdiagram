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
