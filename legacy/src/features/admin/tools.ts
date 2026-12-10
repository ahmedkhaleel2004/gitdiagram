"use client";

import { useSyncExternalStore } from "react";

// Operator tools on public pages (for now, "Regenerate video" on every video)
// show only in a browser opened in operator mode from the dashboard (the
// one-time link sets this cookie), so by default the operator sees pages
// exactly as visitors do. The cookie is only a preference; the server still
// checks the admin session on every action.

const COOKIE = "gd_admin_tools";
const CHANGED = "gd:admin-tools-changed";

function read(): boolean {
  try {
    return document.cookie.split("; ").includes(`${COOKIE}=1`);
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
}

/** Turns the tools on or off in this browser (the claim link turns them on). */
export function setAdminTools(on: boolean): void {
  document.cookie = on
    ? `${COOKIE}=1; Path=/; SameSite=Lax; Max-Age=${30 * 86_400}`
    : `${COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`;
  window.dispatchEvent(new Event(CHANGED));
}

/** Whether this browser shows operator tools on public pages. */
export function useAdminTools(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
