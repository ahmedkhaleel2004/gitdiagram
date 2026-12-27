import { repositoryMarkdownResponse } from "~/server/repository-markdown";

// The repository page as Markdown, for agents. src/proxy.ts rewrites
// /{owner}/{repo}.md and `Accept: text/markdown` requests for the page here
// (or to ./[sponsor] while a sponsor has the Markdown placement).

// Rendered on every request and never stored (repository-markdown.ts says why).
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ username: string; repo: string }> },
) {
  return repositoryMarkdownResponse(await params);
}
