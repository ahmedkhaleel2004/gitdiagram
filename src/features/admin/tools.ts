"use client";

import { useSyncExternalStore } from "react";

// Operator tools on public pages (for now, "Regenerate video" on every video)
// show only in a browser opened in operator mode from the dashboard (the
// one-time link sets this cookie), so by default the operator sees pages
// exactly as visitors do. The cookie is only a preference; the server still
// checks the admin session on every action.

const COOKIE = "gd_admin_tools";

function read(): boolean {
  try {
    return document.cookie.split("; ").includes(`${COOKIE}=1`);
  } catch {
    return false;
  }
}

// The link sets the cookie before the page loads; nothing changes it after.
const subscribe = () => () => undefined;

/** Whether this browser shows operator tools on public pages. */
export function useAdminTools(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}
