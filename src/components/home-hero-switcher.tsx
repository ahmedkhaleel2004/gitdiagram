"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

import {
  DEFAULT_HERO,
  HERO_ATTRIBUTE,
  isHeroVariant,
  type HeroVariantId,
} from "~/features/home/hero-variants";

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
