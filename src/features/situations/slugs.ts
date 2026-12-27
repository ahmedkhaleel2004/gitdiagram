// The situation guides' addresses (/guides/{slug}), apart from their text so
// the Worker's firewall can answer any other /guides/ path with a 404 without
// bundling the pages. content.test.ts keeps the two lists equal.
export const SITUATION_SLUGS = [
  "understand-a-new-codebase",
  "understand-a-monorepo",
  "readme-architecture-diagram",
  "private-repository-diagram",
  "legacy-codebase",
  "system-design-diagram-from-code",
  "ai-tools-that-explain-a-github-repository",
  "github-repo-visualizer",
  "architecture-map-for-ai-coding-agents",
] as const;

/** Guides merged into another one (2026-12-25); next.config.js redirects them. */
export const MERGED_SITUATION_SLUGS = [
  "review-an-unfamiliar-pull-request",
  "technical-interview-codebase-prep",
] as const;

const KNOWN_SLUGS: readonly string[] = [
  ...SITUATION_SLUGS,
  ...MERGED_SITUATION_SLUGS,
];

/** A /guides/ path that is none of the pages (or their Markdown twins). */
export function isUnknownGuidePath(pathname: string): boolean {
  if (!pathname.startsWith("/guides/")) return false;
  const match = /^\/guides\/([^/]+?)(?:\.md|\/llms\.txt)?\/?$/.exec(pathname);
  return !match || !KNOWN_SLUGS.includes(match[1]!);
}
