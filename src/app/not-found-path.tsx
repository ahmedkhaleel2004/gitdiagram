"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Mono } from "~/components/address-card";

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

/** What the 404 says: the address that missed, and the diagram it meant. */
export function NotFoundPath() {
  const pathname = usePathname() ?? "";
  const meant = likelyRepository(pathname);
  return (
    <>
      <p>
        Nothing lives at <Mono>{decodeSafely(pathname) || "/"}</Mono>.
      </p>
      {meant ? (
        <p>
          Did you mean{" "}
          <Link href={`/${meant}`} className="e6-link font-mono text-[0.84em]">
            gitdiagram.com/{meant}
          </Link>
          ?
        </p>
      ) : (
        <p>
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
