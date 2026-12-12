"use client";

import { useCallback, useSyncExternalStore } from "react";

/** A media query, kept live; `fallback` while there is no browser to ask. */
export function useDiagramMedia(query: string, fallback = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener?.("change", onChange);
      return () => list.removeEventListener?.("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore<boolean>(
    subscribe,
    () =>
      typeof window !== "undefined" && window.matchMedia
        ? window.matchMedia(query).matches
        : fallback,
    () => fallback,
  );
}

/** A mouse or trackpad: the diagram is explored in the page. */
export const FINE_POINTER = "(hover: hover) and (pointer: fine)";
