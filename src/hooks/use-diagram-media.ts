"use client";

import { useCallback, useSyncExternalStore } from "react";

/** A media query, kept live; `server` while there is no browser to ask. */
function useMedia<T>(query: string, server: T, fallback: boolean): boolean | T {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener?.("change", onChange);
      return () => list.removeEventListener?.("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore<boolean | T>(
    subscribe,
    () =>
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia(query).matches
        : fallback,
    () => server,
  );
}

/**
 * Whether a media query matches, kept live. The server (and a browser without
 * matchMedia) reads `fallback`, so the first paint matches the server's HTML.
 */
export function useDiagramMedia(query: string, fallback = false): boolean {
  return useMedia(query, fallback, fallback);
}

/**
 * Whether a media query matches, kept live; null on the server and while
 * the page hydrates (its HTML carries both answers and the stylesheet
 * picks), then the browser's answer.
 */
export function useDiagramMediaOnceKnown(query: string): boolean | null {
  return useMedia(query, null, false);
}

/** A mouse or trackpad: the diagram is explored in the page. */
export const FINE_POINTER = "(hover: hover) and (pointer: fine)";
/**
 * A phone, upright or on its side: the repository's keys fold into More
 * (on its side they share one row with the name, so the diagram shows).
 */
export const NARROW_LAYOUT =
  "(max-width: 640px), (max-height: 500px) and (pointer: coarse)";
