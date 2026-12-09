"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  DEFAULT_HERO,
  HERO_ATTRIBUTE,
  HERO_VARIANTS,
  isHeroVariant,
  type HeroVariantId,
} from "~/features/home/hero-variants";
import { isProductionSponsorHost } from "~/lib/sponsor-campaign";
import { cn } from "~/lib/utils";

import styles from "./home-hero-switcher.module.css";

const CHANGE = "gitdiagram:hero";

function currentHero(): HeroVariantId {
  const value = document.documentElement.getAttribute(HERO_ATTRIBUTE);
  return isHeroVariant(value) ? value : DEFAULT_HERO;
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  return () => window.removeEventListener(CHANGE, onChange);
}

function applyHero(id: HeroVariantId) {
  const root = document.documentElement;
  if (id === DEFAULT_HERO) root.removeAttribute(HERO_ATTRIBUTE);
  else root.setAttribute(HERO_ATTRIBUTE, id);
  window.dispatchEvent(new Event(CHANGE));
}

/** The hero layout on show: the default on the server, then whatever
 *  `?hero=` asks for. The attribute on <html> styles it. */
export function useHeroVariant(): HeroVariantId {
  // A client-side visit to the home page runs no inline script: read the
  // address here too, and leave nothing behind on other pages.
  useLayoutEffect(() => {
    const asked = new URLSearchParams(location.search).get("hero");
    if (isHeroVariant(asked) && asked !== currentHero()) applyHero(asked);
    return () => applyHero(DEFAULT_HERO);
  }, []);
  return useSyncExternalStore(subscribe, currentHero, () => DEFAULT_HERO);
}

function chooseHero(id: HeroVariantId) {
  const url = new URL(location.href);
  url.searchParams.set("hero", id);
  window.history.replaceState(window.history.state, "", url);
  applyHero(id);
}

/**
 * A small pill in the corner for trying the hero's layouts: previous,
 * the one on show (a menu of all of them), next. Only on preview hosts,
 * or on the live site with `?hero=` in the address.
 */
export function HeroSwitcher({ picked }: { picked?: HeroVariantId }) {
  const hero = useHeroVariant();
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setShown(
      new URLSearchParams(location.search).has("hero") ||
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
  const index = HERO_VARIANTS.findIndex(({ id }) => id === hero);
  const step = (by: number) => {
    const next =
      HERO_VARIANTS[
        (index + by + HERO_VARIANTS.length) % HERO_VARIANTS.length
      ]!;
    chooseHero(next.id);
  };
  const current = HERO_VARIANTS[index]!;

  return (
    <div ref={rootRef} className={styles.root}>
      {open && (
        <div className={styles.menu} role="menu" aria-label="Hero layouts">
          {HERO_VARIANTS.map(({ id, name, note }, at) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === hero}
              className={styles.item}
              onClick={() => {
                chooseHero(id);
                setOpen(false);
              }}
            >
              <span className="e6-led" data-on={id === hero} aria-hidden />
              <span className={styles.itemText}>
                <span className={styles.itemName}>
                  <span className={styles.itemNumber}>{at + 1}</span>
                  {name}
                  {id === picked && <span className={styles.pick}>Pick</span>}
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
          aria-label="Previous hero layout"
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
          onClick={() => setOpen((was) => !was)}
        >
          <span className={styles.kicker}>Hero</span>
          <span className={styles.current}>{current.name}</span>
          <span className={styles.count}>
            {index + 1}/{HERO_VARIANTS.length}
          </span>
        </button>
        <button
          type="button"
          className={styles.step}
          aria-label="Next hero layout"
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
