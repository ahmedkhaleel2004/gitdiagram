"use client";

import { useEffect, useRef, useState } from "react";

import { LOGO_LOCKUPS, type LogoId } from "~/features/brand/logo-lockups";
import { cn } from "~/lib/utils";

import { chooseLogo, useLogo } from "./logo-store";
import styles from "./logo-switcher.module.css";
import { VariantMark } from "./logo-variant";

/** The lockups I'd pick, marked in the menu. */
const PICKS: ReadonlySet<LogoId> = new Set([
  "bold-soft",
  "heavy",
  "ink-purple",
]);

/**
 * A small pill in the bottom-left corner for trying logo lockups across the
 * site: previous, the one on show (a menu of all of them), next. The pick
 * stays as you move between pages.
 */
export function LogoSwitcher() {
  const logo = useLogo();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.scrollIntoView({ block: "nearest" });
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

  const index = Math.max(
    0,
    LOGO_LOCKUPS.findIndex(({ id }) => id === logo),
  );
  const current = LOGO_LOCKUPS[index]!;
  const step = (by: number) =>
    chooseLogo(
      LOGO_LOCKUPS[(index + by + LOGO_LOCKUPS.length) % LOGO_LOCKUPS.length]!
        .id,
    );

  return (
    <div ref={rootRef} className={styles.root}>
      {open && (
        <div
          ref={menuRef}
          className={styles.menu}
          role="menu"
          aria-label="Logos"
        >
          {LOGO_LOCKUPS.map(({ id, name, mark }, at) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === logo}
              className={styles.item}
              onClick={() => {
                chooseLogo(id);
                setOpen(false);
              }}
            >
              <span className={styles.itemNumber}>{at + 1}</span>
              <VariantMark markId={mark} className={styles.itemMark} />
              <span className={styles.itemName}>{name}</span>
              {PICKS.has(id) && <span className={styles.pick}>Pick</span>}
            </button>
          ))}
        </div>
      )}
      <div className={cn("e6-key-quiet", styles.pill)}>
        <button
          type="button"
          className={styles.step}
          aria-label="Previous logo"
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
          aria-label={`Logo: ${current.name}`}
          onClick={() => setOpen((was) => !was)}
        >
          <span className={styles.kicker}>Logo</span>
          <VariantMark markId={current.mark} className={styles.pillMark} />
          <span className={styles.current}>{current.name}</span>
          <span className={styles.count}>
            {index + 1}/{LOGO_LOCKUPS.length}
          </span>
        </button>
        <button
          type="button"
          className={styles.step}
          aria-label="Next logo"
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
