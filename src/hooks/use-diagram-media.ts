"use client";

import { useCallback, useSyncExternalStore } from "react";

/** A media query, kept live; false while there is no browser to ask. */
export function useDiagramMedia(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener?.("change", onChange);
      return () => list.removeEventListener?.("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore<boolean>(
    subscribe,
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}

/** A mouse or trackpad: the diagram is explored in the page. */
export const FINE_POINTER = "(hover: hover) and (pointer: fine)";
