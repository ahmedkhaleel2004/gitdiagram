// The rules of the Next.js proxy (src/proxy.ts) as plain functions, so the
// Cloudflare Worker entry (cloudflare/worker.ts) can apply the very same ones
// without loading Next.js: the Cloudflare build leaves the proxy out
// (scripts/cf-drop-proxy.mjs).

import { markdownSponsorCampaign } from "./sponsor-campaign";

interface HeaderReader {
  get(name: string): string | null;
}

// First path segments that are the site's own, never a GitHub owner. The
// longer list in cloudflare-edge.ts adds sections that must not be here: a
// page under one of these has no Markdown twin.
export const RESERVED_FIRST_SEGMENTS = new Set([
  "api",
  "phx9a",
  "_next",
  "out",
  "sitemap",
  "admin",
  "mcp",
  "mcp-app",
  ".well-known",
]);

// The site's own pages with a Markdown twin ({page}/llms.txt). No sponsor's
// line is on them, so they have no copy per campaign as repositories do.
const OWN_MARKDOWN_SECTIONS = new Set([
  "architecture-examples",
  "compare",
  "guides",
]);

/**
 * Search-engine crawlers and AI agents whose page fetches are counted. The
 * proxy's matcher repeats this list as a literal (Next reads the matcher at
 * build time); a test keeps the two equal.
 */
export const COUNTED_AGENT_PATTERN =
  "(?:ChatGPT-User|OAI-SearchBot|GPTBot|Claude-User|Claude-SearchBot|ClaudeBot|anthropic-ai|Perplexity|MistralAI-User|DuckAssistBot|GoogleAgent|Gemini-Deep-Research|Googlebot|bingbot|Applebot|meta-externalagent|CCBot|cohere-ai|YouBot)";

const COUNTED_AGENT = new RegExp(COUNTED_AGENT_PATTERN);
const MARKDOWN_ACCEPT = /(?:^|,)\s*text\/markdown\s*(?:[;,]|$)/i;
const NOT_PAGES = /^\/(?:api|phx9a|_next)\//;

/**
 * Where the Markdown twin of a repository page lives, when this request asks
 * for it: /{owner}/{repo}.md, or the page URL with `Accept: text/markdown`
 * (agents; browsers never send it). User agents are never sniffed. While a
 * sponsor has the Markdown placement, the path names its campaign, so the
 * line starts and stops on the campaign's own dates (no answer is stored).
 */
function markdownRoute(
  pathname: string,
  accept: string | null,
  now: number,
): string | null {
  const match = /^\/([^/]+)\/([^/]+?)(\.md)?\/?$/.exec(pathname);
  if (!match) return null;
  const [, owner, repo, extension] = match;
  if (!owner || !repo || RESERVED_FIRST_SEGMENTS.has(owner.toLowerCase())) {
    return null;
  }
  const wantsMarkdown =
    Boolean(extension) || MARKDOWN_ACCEPT.test(accept ?? "");
  if (!wantsMarkdown) return null;
  const sponsor = OWN_MARKDOWN_SECTIONS.has(owner.toLowerCase())
    ? undefined
    : markdownSponsorCampaign(`/${owner}/${repo}`.toLowerCase(), now);
  return `/${owner}/${repo}/llms.txt${sponsor ? `/${sponsor.id}` : ""}`;
}

/** Which part of the site a counted fetch was for. */
function fetchSurface(path: string, markdown: boolean): string {
  // The site's own sections (/compare/{tool}) look like /{owner}/{repo}.
  const first = path.split("/")[1]?.toLowerCase() ?? "";
  if (OWN_MARKDOWN_SECTIONS.has(first) || RESERVED_FIRST_SEGMENTS.has(first))
    return markdown ? `${first}-md` : first;
  if (markdown) return "repo-md";
  if (path === "/") return "home";
  if (path === "/llms.txt" || path === "/llms-full.txt") return path.slice(1);
  if (/^\/[^/]+\/[^/]+\/video\/?$/.test(path)) return "watch";
  if (/^\/[^/]+\/[^/]+\/?$/.test(path)) return "repo";
  return path.split("/")[1]?.slice(0, 30) || "other";
}

/** The lowercase address of a mixed-case repository URL, else null. */
function canonicalRepositoryPath(pathname: string): string | null {
  return !/^\/(?:api|phx9a|_next)\//i.test(pathname) &&
    /^\/[^/]+\/[^/]+(?:\/opengraph-image)?\/?$/.test(pathname) &&
    pathname !== pathname.toLowerCase()
    ? pathname.toLowerCase()
    : null;
}

const REPOSITORY_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
/** A second path segment holding anything a repository's name cannot. */
const STRAY_CHARACTERS = /^\/[^/]+\/[^/]*[^/A-Za-z0-9._-][^/]*\/?$/;

/**
 * The address meant by one that was pasted with what stood after it in a
 * sentence ("/owner/repo$", "/owner/repo**", "/owner/repo…"), or cut in the
 * middle of an escape ("/owner/repo%", which no server can decode), else
 * null. Only what follows the name goes: GitHub allows none of it in one.
 */
function repairedRepositoryPath(pathname: string): string | null {
  if (!STRAY_CHARACTERS.test(pathname)) return null;
  const [, owner = "", raw = ""] = pathname.split("/");
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(owner) ||
    RESERVED_FIRST_SEGMENTS.has(owner.toLowerCase())
  )
    return null;
  let name = raw;
  // A copied address can be escaped more than once.
  for (let pass = 0; pass < 3 && name.includes("%"); pass += 1) {
    try {
      name = decodeURIComponent(name);
    } catch {
      name = name.slice(0, name.indexOf("%"));
    }
  }
  name = name.replace(/[^A-Za-z0-9._-]+$/, "");
  return REPOSITORY_NAME.test(name) ? `/${owner}/${name}`.toLowerCase() : null;
}

export type ProxyDecision =
  /** A forged Server Action: 404, never cached. */
  | { action: "reject" }
  /** A mixed-case or badly pasted repository URL: 308 to this path, query kept. */
  | { action: "redirect"; pathname: string }
  /** The Markdown twin: serve this path on the requested URL. */
  | { action: "rewrite"; pathname: string }
  | { action: "next" };

/**
 * What the proxy does with a request, and the surface its fetch is counted
 * under when a known crawler made it (null for a rejected request).
 */
export function proxyDecision(
  method: string,
  pathname: string,
  headers: HeaderReader,
  now = Date.now(),
): { decision: ProxyDecision; surface: string | null } {
  if (headers.get("next-action") !== null)
    return { decision: { action: "reject" }, surface: null };
  const reads = method === "GET" || method === "HEAD";
  const markdown = reads
    ? markdownRoute(pathname, headers.get("accept"), now)
    : null;
  const surface = fetchSurface(pathname, Boolean(markdown));
  if (!reads) return { decision: { action: "next" }, surface };
  // Only odd repository URLs and Markdown requests get past here in
  // production.
  const canonical =
    repairedRepositoryPath(pathname) ?? canonicalRepositoryPath(pathname);
  if (canonical)
    return { decision: { action: "redirect", pathname: canonical }, surface };
  if (markdown)
    return { decision: { action: "rewrite", pathname: markdown }, surface };
  return { decision: { action: "next" }, surface };
}

/**
 * Whether a request enters the proxy at all: its `config.matcher`, for the
 * Worker, which has no Next.js in front to apply it. Everything else (an
 * ordinary visitor on an ordinary page) is never looked at.
 */
export function entersProxy(pathname: string, headers: HeaderReader): boolean {
  if (headers.get("next-action") !== null) return true;
  if (NOT_PAGES.test(`${pathname}/`)) return false;
  // Mixed-case repository URLs (and their social picture).
  if (
    /^\/(?=[^/]*[A-Z]|[^/]+\/[^/]*[A-Z])[^/]+\/[^/]+(?:\/opengraph-image)?\/?$/.test(
      pathname,
    )
  )
    return true;
  // A repository URL with characters no name has.
  if (STRAY_CHARACTERS.test(pathname)) return true;
  // A repository page's Markdown twin, by extension or by Accept.
  if (/^\/[^/]+\/[^/]+\.md\/?$/.test(pathname)) return true;
  if (
    /^\/[^/]+\/[^/]+\/?$/.test(pathname) &&
    /text\/markdown/.test(headers.get("accept") ?? "")
  )
    return true;
  // Known crawlers and AI agents, counted on every page.
  return COUNTED_AGENT.test(headers.get("user-agent") ?? "");
}
