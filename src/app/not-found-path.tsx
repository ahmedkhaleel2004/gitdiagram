"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Mono } from "~/components/address-card";
import { useHydrated } from "~/hooks/use-hydrated";

/** First path segments that are GitDiagram's own pages, never an owner. */
const SITE_SECTIONS = new Set([
  "_next",
  "about",
  "advertise",
  "api",
  "architecture-examples",
  "best-codebase-visualization-tools",
  "browse",
  "compare",
  "guides",
  "most-starred-repositories",
  "open-source-architecture-2026",
  "privacy",
  "reels",
  "support",
  "terms",
  "videos",
  "visualize-codebase",
]);
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
/** What follows owner/repo in a GitHub link: a file, a branch, an issue… */
const GITHUB_SUB_ROUTES = new Set([
  "actions",
  "activity",
  "archive",
  "blame",
  "blob",
  "branches",
  "commit",
  "commits",
  "compare",
  "contributors",
  "deployments",
  "discussions",
  "edit",
  "find",
  "forks",
  "graphs",
  "issues",
  "labels",
  "milestones",
  "network",
  "packages",
  "projects",
  "pull",
  "pulls",
  "pulse",
  "raw",
  "releases",
  "search",
  "security",
  "settings",
  "stargazers",
  "tags",
  "tree",
  "watchers",
  "wiki",
]);

/**
 * The diagram a mistyped address most likely meant: a GitHub link with the
 * domain swapped (/owner/repo/blob/..., /owner/repo/issues/...) means
 * /owner/repo. Null when the address doesn't look like one.
 */
export function likelyRepository(pathname: string): string | null {
  let parts: string[];
  try {
    parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts.length < 3) return null;
  const [owner, repo, section] = parts as [string, string, string];
  if (SITE_SECTIONS.has(owner.toLowerCase())) return null;
  if (!GITHUB_SUB_ROUTES.has(section.toLowerCase())) return null;
  if (!NAME.test(owner) || !NAME.test(repo) || repo.startsWith("."))
    return null;
  return `${owner}/${repo.replace(/\.git$/, "")}`;
}

/**
 * What the 404 says: the address that missed, and the diagram it meant.
 * The 404 is drawn once ahead of time for every address, so the server's
 * copy can't know which one missed: it names the address only once the
 * page runs in the browser (naming it in the server's copy would differ
 * from the browser's and break hydration).
 */
export function NotFoundPath() {
  const hydrated = useHydrated();
  const pathname = usePathname() ?? "";
  const path = hydrated ? decodeSafely(pathname) || "/" : null;
  const meant = path === null ? null : likelyRepository(pathname);
  return (
    <>
      <p>
        Nothing lives at{" "}
        {path === null ? <span>this address</span> : <Mono>{path}</Mono>}
        <span>.</span>
      </p>
      {meant ? (
        <p key="meant">
          Did you mean{" "}
          <Link href={`/${meant}`} className="e6-link font-mono text-[0.84em]">
            gitdiagram.com/{meant}
          </Link>
          ?
        </p>
      ) : (
        <p key="format">
          GitDiagram addresses are a repository&rsquo;s owner and name, as on
          GitHub: <Mono>gitdiagram.com/owner/repo</Mono>.
        </p>
      )}
    </>
  );
}

function decodeSafely(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
