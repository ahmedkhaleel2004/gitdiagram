"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  chooseWideView,
  currentWideView,
  DEFAULT_WIDE_VIEW,
  PICKED_WIDE_VIEW,
  subscribeWideView,
  WIDE_VIEWS,
  type WideViewId,
} from "~/features/diagram/wide-views";
import { isProductionSponsorHost } from "~/lib/sponsor-campaign";
import { cn } from "~/lib/utils";

import styles from "./wide-view-switcher.module.css";

/** The wide-diagram view on show: the default on the server, then
 *  whatever `?view=` (or the switcher) asks for. */
export function useWideView(): WideViewId {
  return useSyncExternalStore(
    subscribeWideView,
    currentWideView,
    () => DEFAULT_WIDE_VIEW,
  );
}

/**
 * A small pill in the corner for trying how the page holds its diagram:
 * previous, the one on show (a menu of all of them), next. It applies in
 * place. Only on preview hosts, or on the live site with `?view=` in the
 * address. (The home hero's switcher, home-hero-switcher.tsx, is its twin.)
 */
export function WideViewSwitcher() {
  const view = useWideView();
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setShown(
      new URLSearchParams(location.search).has("view") ||
        !isProductionSponsorHost(location.hostname),
    );
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!shown) return null;
  const index = WIDE_VIEWS.findIndex(({ id }) => id === view);
  const step = (by: number) => {
    const next =
      WIDE_VIEWS[(index + by + WIDE_VIEWS.length) % WIDE_VIEWS.length]!;
    chooseWideView(next.id);
  };
  const current = WIDE_VIEWS[index]!;

  return (
    <div ref={rootRef} className={styles.root}>
      {open && (
        <div
          className={styles.menu}
          role="menu"
          aria-label="How the page holds the diagram"
        >
          {WIDE_VIEWS.map(({ id, name, note }, at) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === view}
              className={styles.item}
              onClick={() => {
                chooseWideView(id);
                setOpen(false);
              }}
            >
              <span className="e6-led" data-on={id === view} aria-hidden />
              <span className={styles.itemText}>
                <span className={styles.itemName}>
                  <span className={styles.itemNumber}>{at + 1}</span>
                  {name}
                  {id === PICKED_WIDE_VIEW && (
                    <span className={styles.pick}>Pick</span>
                  )}
                </span>
                <span className={styles.itemNote}>{note}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className={cn("e6-key-quiet", styles.pill)}>
        <button
          type="button"
          className={styles.step}
          aria-label="Previous diagram view"
          onClick={() => step(-1)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10 3.5 5.5 8l4.5 4.5" />
          </svg>
        </button>
        <button
          type="button"
          className={styles.name}
          aria-haspopup="menu"
          aria-expanded={open}
          title={current.note}
          onClick={() => setOpen((was) => !was)}
        >
          <span className={styles.kicker}>Diagram</span>
          <span className={styles.current}>{current.name}</span>
          <span className={styles.count}>
            {index + 1}/{WIDE_VIEWS.length}
          </span>
        </button>
        <button
          type="button"
          className={styles.step}
          aria-label="Next diagram view"
          onClick={() => step(1)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3.5 10.5 8 6 12.5" />
          </svg>
        </button>
      </div>
    </div>
  );
}
