/**
 * GitHub's page for a new fine-grained token, prefilled for GitDiagram:
 * Contents read-only, expiring in 30 days, and limited to the repository's
 * owner when one is known.
 */
export function githubTokenUrl(repository?: string): string {
  const url = new URL("https://github.com/settings/personal-access-tokens/new");
  url.search = new URLSearchParams({
    name: "GitDiagram",
    description: "Read selected repositories to generate architecture diagrams",
    expires_in: "30",
    contents: "read",
    ...(repository ? { target_name: repository.split("/")[0]! } : {}),
  }).toString();
  return url.toString();
}
