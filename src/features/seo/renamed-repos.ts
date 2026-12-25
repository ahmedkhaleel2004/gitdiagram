import names from "./renamed-repos.json";

// Well-known repositories GitHub has renamed that have a page under both
// names (facebook/react and react/react): lowercase old names, asked of GitHub
// on 2026-12-25. Google gets the page under the current name only. An old name
// whose new one has no page yet is not here, so it stays.
const RENAMED: ReadonlySet<string> = new Set(names);

export function isRenamedRepository(owner: string, repo: string): boolean {
  return RENAMED.has(`${owner}/${repo}`.toLowerCase());
}
