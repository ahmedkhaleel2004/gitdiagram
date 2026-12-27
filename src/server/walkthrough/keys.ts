// Plain functions, no `server-only`, so scripts can import them.

const segment = (value: string) =>
  encodeURIComponent(value.trim().toLowerCase());

/** The one stored walkthrough of a public repository, in the public bucket. */
export function walkthroughKey(owner: string, repo: string): string {
  return `walkthrough/v1/${segment(owner)}/${segment(repo)}.json`;
}
