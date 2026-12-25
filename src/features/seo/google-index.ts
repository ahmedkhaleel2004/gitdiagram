import type { Metadata } from "next";
import { COLLECTION_NAME } from "~/features/browse/catalog";

/**
 * Which repository pages Google may show. On 2026-12-20 Google stopped showing
 * nearly the whole site, days after its index had gone from 44,000 of our
 * pages to 228,000, most of them for repositories nobody had starred. So
 * Google gets only the pages worth a search result; every page still works,
 * and Bing and the AI assistants, whose visitors do use the others, keep all
 * of them (the tag is for Googlebot alone).
 *
 * To widen or narrow it, change this number: pages follow on their next
 * render, the sitemap within the hour.
 */
export const GOOGLE_MIN_STARS = 500;

/**
 * When the rule began. The sitemap gives it as the date of every page made
 * earlier, so Google fetches each one again and sees which it is.
 */
export const GOOGLE_RULE_SINCE = new Date("2026-12-25T00:00:00Z");

/**
 * Diagrams made before this have no components or connections, only a picture
 * and a paragraph (every one of 24 sampled from March 2026 or earlier, none
 * from April on). The page looks at the diagram itself; the sitemap, which
 * only has the index, goes by the date.
 */
export const STRUCTURED_SINCE = Date.parse("2026-04-01T00:00:00Z");

// Whole words of a name that says piracy, cheating or adult content. Only the
// plain cases: "cheat-sheet", "keygen-api" and "nsfw-filter" are real tools.
const UNWANTED_NAME =
  /(?:^|[-_.])(?:cracked|warez|nulled|piracy|aimbots?|wallhacks?|hentai|porn|rule34|stealers?|nitro-generator)(?:$|[-_.])/i;

/** Whether the repository itself, by name and stars, belongs in Google. */
export function isGoogleRepository(
  repo: string,
  stars: number | null | undefined,
): boolean {
  return (
    (stars ?? 0) >= GOOGLE_MIN_STARS &&
    !COLLECTION_NAME.test(repo) &&
    !UNWANTED_NAME.test(repo)
  );
}

/** The robots metadata of a page Google leaves out and everyone else keeps. */
export const HIDDEN_FROM_GOOGLE: Metadata["robots"] = {
  index: true,
  follow: true,
  googleBot: { index: false, follow: true },
};

/** The same as a header, for answers that are not HTML. */
export const HIDDEN_FROM_GOOGLE_HEADER = {
  "X-Robots-Tag": "googlebot: noindex",
} as const;
