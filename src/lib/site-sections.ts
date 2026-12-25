import { RESERVED_FIRST_SEGMENTS } from "./proxy-rules";

/**
 * First path segments that are the site's own, never a GitHub owner. A new
 * section with pages under it goes here (a test compares this with src/app):
 * otherwise `/{section}/{page}` is taken for a repository's page, by the edge
 * and by the figures on /advertise.
 */
export const OWN_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  ...RESERVED_FIRST_SEGMENTS,
  "video-engine",
  "sponsors",
  "sponsor-previews",
  "og-fonts",
  // The diagram layout engine and its font (public/diagram-layout); no
  // GitHub account has the name.
  "diagram-layout",
  // The comparison pages (/compare/{tool}). GitHub reserves the name, so no
  // owner is called "compare".
  "compare",
  // The situation guides (/guides/{slug}). GitHub reserves this name too.
  "guides",
  // The architecture hubs (/architecture-examples/{hub}); no GitHub account
  // has the name.
  "architecture-examples",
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
