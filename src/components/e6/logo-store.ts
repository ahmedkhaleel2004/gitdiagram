"use client";

import { useSyncExternalStore } from "react";

import {
  DEFAULT_LOGO,
  isLogoId,
  LOGO_ATTRIBUTE,
  LOGO_OPT_IN_KEY,
  LOGO_STORAGE_KEY,
  type LogoId,
} from "~/features/brand/logo-lockups";
import { isProductionSponsorHost } from "~/lib/sponsor-campaign";

const CHANGE = "gitdiagram:logo";

function current(): LogoId {
  const value = document.documentElement.getAttribute(LOGO_ATTRIBUTE);
  return isLogoId(value) ? value : DEFAULT_LOGO;
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  return () => window.removeEventListener(CHANGE, onChange);
}

/** The lockup on show: today's on the server, then the visitor's pick (the
 *  inline LOGO_SCRIPT has already marked <html> with it). */
export function useLogo(): LogoId {
  return useSyncExternalStore(subscribe, current, () => DEFAULT_LOGO);
}

/** Preview hosts always; the live site only after `?logo=` this visit. */
export function logoTrialAllowed() {
  try {
    return (
      !isProductionSponsorHost(location.hostname) ||
      sessionStorage.getItem(LOGO_OPT_IN_KEY) === "1" ||
      new URLSearchParams(location.search).has("logo")
    );
  } catch {
    return !isProductionSponsorHost(location.hostname);
  }
}

export function chooseLogo(id: LogoId) {
  const root = document.documentElement;
  if (id === DEFAULT_LOGO) root.removeAttribute(LOGO_ATTRIBUTE);
  else root.setAttribute(LOGO_ATTRIBUTE, id);
  try {
    localStorage.setItem(LOGO_STORAGE_KEY, id);
  } catch {
    // Storage blocked: the pick lasts until the next full load.
  }
  const url = new URL(location.href);
  url.searchParams.set("logo", id);
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event(CHANGE));
}
