import { safeDecode } from "./safe-decode";

/**
 * Repository pages kept out of search engines because the repository's owner
 * asked. The page stays reachable for anyone with the link; it gets `noindex`
 * (the robots meta tag and an `X-Robots-Tag` header, also on its video page
 * and Markdown twin) and leaves the sitemap. robots.txt is untouched: a
 * crawler has to fetch the page to see its `noindex`.
 *
 * One lowercase `owner/repo` per request.
 */
const NOINDEX_REPOSITORIES: ReadonlySet<string> = new Set([
  "romhackman/minimsys",
]);

export function isNoindexRepository(owner: string, repo: string): boolean {
  return NOINDEX_REPOSITORIES.has(`${owner}/${repo}`.toLowerCase());
}

/**
 * Whether a request path belongs to an opted-out repository: its page, the
 * Markdown twin (`/owner/repo.md`) and anything under it (`/owner/repo/video`).
 */
export function isNoindexRepositoryPath(pathname: string): boolean {
  const [, owner, repo] = pathname.split("/");
  if (!owner || !repo) return false;
  const decodedOwner = safeDecode(owner);
  const decodedRepo = safeDecode(repo);
  return (
    isNoindexRepository(decodedOwner, decodedRepo) ||
    isNoindexRepository(decodedOwner, decodedRepo.replace(/\.md$/i, ""))
  );
}
