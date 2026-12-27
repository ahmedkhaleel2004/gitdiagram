import { RESERVED_FIRST_SEGMENTS } from "./proxy-rules";

/**
 * The site's own sections with pages under them (/guides/{slug}). GitHub
 * reserves "compare" and "guides", and no account is called
 * "architecture-examples", so none of them hides an owner. A test compares
 * the list with src/app. The repository figures on /advertise count these
 * pages too: a new section changes what their labels must say
 * (sponsor-content.ts).
 */
export const OWN_PAGE_SECTIONS: readonly string[] = [
  "architecture-examples",
  "compare",
  "guides",
];

/**
 * First path segments that hold no pages: files, APIs and the like. Never a
 * GitHub owner.
 */
export const NOT_PAGE_SEGMENTS: readonly string[] = [
  ...RESERVED_FIRST_SEGMENTS,
  "video-engine",
  "sponsors",
  "sponsor-previews",
  "og-fonts",
  // The diagram layout engine and its font (public/diagram-layout); no
  // GitHub account has the name.
  "diagram-layout",
];

/** First path segments that are the site's own, never a GitHub owner. */
export const OWN_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  ...NOT_PAGE_SEGMENTS,
  ...OWN_PAGE_SECTIONS,
]);

/**
 * GitHub's own sections that visitors reach here by swapping the domain
 * (/topics/react). No GitHub account has these names, so what opens is a
 * repository page that finds no repository.
 */
export const GITHUB_SECTIONS: readonly string[] = [
  "account",
  "advisories",
  "apps",
  "auth",
  "codespaces",
  "collections",
  "copilot",
  "events",
  "explore",
  "features",
  "issues",
  "login",
  "marketplace",
  "notifications",
  "orgs",
  "pulls",
  "resources",
  "search",
  "security",
  "sessions",
  "settings",
  "solutions",
  "stars",
  "topics",
  "trending",
  "users",
];
