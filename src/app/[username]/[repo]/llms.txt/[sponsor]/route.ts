import { repositoryMarkdownResponse } from "~/server/repository-markdown";

// The repository page as Markdown with one sponsor's line: where the proxy
// sends a Markdown request while that campaign has the placement. Any other ID
// is a 404.

// Rendered on every request and never stored (repository-markdown.ts says why).
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  {
    params,
  }: { params: Promise<{ username: string; repo: string; sponsor: string }> },
) {
  const { username, repo, sponsor } = await params;
  return repositoryMarkdownResponse({ username, repo, sponsorId: sponsor });
}
