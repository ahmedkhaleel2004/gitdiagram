// A repository's name as people read it. Addresses on the site are lowercase
// (/microsoft/typescript), but a title or a heading spells the repository the
// way GitHub does ("microsoft/TypeScript"), when the stored diagram knows it
// (DiagramStateResponse.githubName, written from GitHub's own answer at each
// generation). Where it does not, the names given are used as they are.

export interface RepositoryName {
  owner: string;
  repo: string;
}

/** The repository's address on the site, as its canonical URL has it. */
export function repositoryPath(owner: string, repo: string): string {
  return `/${encodeURIComponent(owner.toLowerCase())}/${encodeURIComponent(repo.toLowerCase())}`;
}

/**
 * The repository as GitHub spells it, or the names given when `githubName`
 * is missing or names another repository (GitHub answers a renamed one under
 * its new name: the page is still the old one's).
 */
export function repositoryName(
  owner: string,
  repo: string,
  githubName?: string | null,
): RepositoryName {
  const [githubOwner, githubRepo, extra] = githubName?.split("/") ?? [];
  if (
    githubOwner &&
    githubRepo &&
    extra === undefined &&
    githubOwner.toLowerCase() === owner.toLowerCase() &&
    githubRepo.toLowerCase() === repo.toLowerCase()
  ) {
    return { owner: githubOwner, repo: githubRepo };
  }
  return { owner, repo };
}

/**
 * GitHub's `owner/repo` spelling when it names the repository asked for (in
 * any letter case), else null: what a generation stores.
 */
export function sameRepositoryName(
  owner: string,
  repo: string,
  githubName: string | null | undefined,
): string | null {
  const name = repositoryName(owner, repo, githubName);
  return githubName === `${name.owner}/${name.repo}` ? githubName : null;
}

/**
 * Text that starts a title. A name in lowercase only ("gleam") gets a
 * capital first letter, so the title does not
 * open in lowercase; a name with any capital of its own ("eBPF", "iOS") is the project's spelling and
 * is kept. A title that opens with an owner/repo path keeps it as written:
 * capitalising "gleam-lang/gleam" would invent a name.
 */
export function titleStart(text: string): string {
  const word = text.split(/\s/, 1)[0] ?? "";
  // An owner/repo path is an identifier: "Gleam-lang/gleam" would be a name
  // nobody has.
  if (word.includes("/")) return text;
  if (word !== word.toLowerCase()) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
