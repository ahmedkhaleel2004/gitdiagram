"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ThemeProvider } from "next-themes";

import { migrateLegacyCredentialStorage } from "~/features/credentials/api";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import { SEARCH_SETTLED_MS, TYPED_SEARCH_PATHS } from "~/lib/typed-search";

/** The search in an address whose page rewrites it as you type, else null. */
function typedSearch(address: string) {
  const { pathname, searchParams } = new URL(address);
  return TYPED_SEARCH_PATHS.includes(pathname)
    ? { pathname, q: searchParams.get("q") ?? "" }
    : null;
}

/**
 * One page view per address, except while someone types in a search that
 * rewrites the address with every letter: a search counts once it has
 * rested. One left sooner, emptied, or typed back to the address counted
 * last does not.
 */
function PostHogPageviewTracker() {
  const pathname = usePathname();
  const queryString = useSearchParams().toString();
  const shown = useRef<string | null>(null);
  const counted = useRef<string | null>(null);

  useEffect(() => {
    const address = `${window.location.origin}${pathname}${
      queryString ? `?${queryString}` : ""
    }`;
    const count = () => {
      counted.current = address;
      captureAnalyticsEvent("$pageview", { $current_url: address });
    };
    const before = shown.current ? typedSearch(shown.current) : null;
    shown.current = address;
    const now = typedSearch(address);
    const typing =
      now && now.pathname === before?.pathname && now.q !== before.q;
    if (!typing) {
      count();
      return;
    }
    if (!now.q || address === counted.current) return;
    const settled = window.setTimeout(count, SEARCH_SETTLED_MS);
    return () => window.clearTimeout(settled);
  }, [pathname, queryString]);

  return null;
}

function AnalyticsAfterCredentialMigration() {
  const [migrationComplete, setMigrationComplete] = useState(false);

  useEffect(() => {
    let active = true;
    void migrateLegacyCredentialStorage()
      .then((complete) => {
        if (active && complete) {
          setMigrationComplete(true);
        }
      })
      .catch(() => {
        // Keep analytics disabled. A later app load can retry the migration.
      });
    return () => {
      active = false;
    };
  }, []);

  if (!migrationComplete) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <PostHogPageviewTracker />
    </Suspense>
  );
}

export function CSPostHogProvider({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      enableSystem={false}
      storageKey="gitdiagram-theme"
    >
      <AnalyticsAfterCredentialMigration />
      {children}
    </ThemeProvider>
  );
}
