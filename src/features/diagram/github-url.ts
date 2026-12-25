export interface ParsedGitHubRepo {
  username: string;
  repo: string;
}

// Accepts any page under the repository (tree/blob/issues/pulls/...) plus
// query strings and fragments, so pasted deep links resolve to the repo, with
// or without the scheme.
const GITHUB_URL_PATTERN =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([a-zA-Z0-9-_]+)\/([a-zA-Z0-9-_.]+)(?:[/?#].*)?$/i;
// GitHub's SSH endpoint on port 443 uses a separate hostname.
const GITHUB_SSH_PATTERN =
  /^(?:(?:ssh:\/\/)?git@github\.com[:/]|ssh:\/\/git@ssh\.github\.com:443\/)([a-zA-Z0-9-_]+)\/([a-zA-Z0-9-_.]+)\/?$/i;
const GITHUB_REPO_SHORTHAND_PATTERN = /^([a-zA-Z0-9-_]+)\/([a-zA-Z0-9-_.]+)$/;

const GIT_SUFFIX = ".git";

function stripGitSuffix(repo: string): string {
  if (repo.endsWith(GIT_SUFFIX) && repo.length > GIT_SUFFIX.length) {
    return repo.slice(0, -GIT_SUFFIX.length);
  }

  return repo;
}

function repoFromMatch(match: RegExpExecArray | null): ParsedGitHubRepo | null {
  if (!match?.[1] || !match[2]) return null;
  const repo = stripGitSuffix(match[2]);
  // Not repository names: a browser reads them as steps in a path.
  if (repo === "." || repo === "..") return null;
  return { username: match[1], repo };
}

function parseGitHubSshRemote(input: string): ParsedGitHubRepo | null {
  return repoFromMatch(GITHUB_SSH_PATTERN.exec(input.trim()));
}

export function parseGitHubRepoUrl(url: string): ParsedGitHubRepo | null {
  const input = url.trim();
  return (
    repoFromMatch(GITHUB_REPO_SHORTHAND_PATTERN.exec(input)) ??
    repoFromMatch(GITHUB_URL_PATTERN.exec(input)) ??
    parseGitHubSshRemote(input)
  );
}
