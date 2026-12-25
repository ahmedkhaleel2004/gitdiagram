// What the two Workers in front of the server (edge-handler.ts, worker.ts) do
// alike with a visitor's request: the firewall, the count of AI agents'
// fetches, and an answer's headers and 304s. Nothing here imports from
// .open-next, so the edge Worker stays small and its tests need no build.
import { agentFetchCommands } from "../src/lib/agent-families";
import {
  edgeDecision,
  isAuthorizedWarmRequest,
  isPlatformResponseHeader,
  matchesEtag,
  visitorCacheControl,
  type EdgeRateLimit,
} from "../src/lib/cloudflare-edge";
import { isManualEncodedResponse } from "../src/lib/colo-cache";
import { isNoindexRepositoryPath } from "../src/lib/noindex-repos";
import { stateRequest, type StateNamespace } from "../src/lib/runtime-state";

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

type RateLimits = { [Name in EdgeRateLimit]?: RateLimit };

/** The bindings this file reads, which both Workers have. */
export interface VisitorEnv extends RateLimits {
  RUNTIME_STATE?: StateNamespace;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  CRON_SECRET?: string;
}

export const SITE_HOSTNAME = "gitdiagram.com";

/**
 * Counts a page fetch by a known crawler or AI agent (one Redis pipeline,
 * after the response; src/server/visibility/agent-fetch.ts does the same on
 * the server). Never throws and never slows the answer.
 */
export function countAgentFetch(
  env: VisitorEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  userAgent: string | null,
  surface: string,
): void {
  const commands = agentFetchCommands(userAgent, surface);
  const base = env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  if (!commands || !base || !env.UPSTASH_REDIS_REST_TOKEN) return;
  ctx.waitUntil(
    stateRequest(env.RUNTIME_STATE, `${base}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}`,
        "Content-Type": "application/json",
        // The edge Worker does not load outgoing-fetch.ts, which adds it.
        "User-Agent": "node",
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(5_000),
    }).then(
      (response) => response.body?.cancel(),
      () => undefined,
    ),
  );
}

export const notFound = () =>
  new Response("Not Found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });

/** What the firewall's rules say of a request (src/lib/cloudflare-edge.ts). */
export const firewallDecision = (request: Request, pathname: string) =>
  edgeDecision(
    pathname,
    Boolean(
      (request as Request & { cf?: { verifiedBotCategory?: unknown } }).cf
        ?.verifiedBotCategory,
    ),
  );

/** The firewall rules Vercel ran in front of the app; null lets it through. */
export async function firewall(
  request: Request,
  env: VisitorEnv,
  pathname: string,
): Promise<Response | null> {
  const decision = firewallDecision(request, pathname);
  if (decision?.action === "missing") return notFound();
  if (decision?.action === "limit") {
    if (
      decision.limit === "LIMIT_REPO_PAGE" &&
      isAuthorizedWarmRequest(request.headers, env.CRON_SECRET)
    ) {
      return null;
    }
    const key = request.headers.get("cf-connecting-ip") ?? "unknown";
    // A limiter that cannot answer never blocks a visitor.
    const allowed = await env[decision.limit]
      ?.limit({ key })
      .then((outcome) => outcome.success)
      .catch(() => true);
    if (allowed === false)
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "Cache-Control": "no-store", "Retry-After": "60" },
      });
  }
  return null;
}

/**
 * The app's response as Vercel would have passed it on: without the cache
 * directives and headers meant for the platform, and with next.config.js's
 * site-wide headers (`siteHeaders`) on the answers OpenNext leaves them off
 * (redirects, the proxy's own answers). On the PostHog rewrite and on a
 * container's answers (an image built without the Worker's settings) they
 * replace what is there.
 */
export function visitorResponse(
  response: Response,
  url: URL,
  siteHeaders: Record<string, string>,
  replaceSiteHeaders = url.pathname.startsWith("/phx9a/"),
): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  const cacheControl = headers.get("cache-control");
  if (cacheControl)
    headers.set("cache-control", visitorCacheControl(cacheControl));
  for (const name of [...headers.keys()])
    if (isPlatformResponseHeader(name)) headers.delete(name);
  // The Markdown twin of a repository page answers on the page's own URL.
  if (
    headers.get("content-type")?.startsWith("text/markdown") &&
    !/\baccept\b/i.test(headers.get("vary") ?? "")
  )
    headers.append("vary", "Accept");
  for (const [name, value] of Object.entries(siteHeaders))
    if (replaceSiteHeaders || !headers.has(name)) headers.set(name, value);
  // Only the real site belongs in search results, not its copy on
  // workers.dev (Vercel does the same on its own hostnames).
  // Nor a repository page its owner opted out of (src/lib/noindex-repos.ts).
  if (
    (url.hostname !== SITE_HOSTNAME || isNoindexRepositoryPath(url.pathname)) &&
    !/\bnoindex\b/i.test(headers.get("x-robots-tag") ?? "")
  )
    headers.append("x-robots-tag", "noindex");
  const init: ResponseInit & { encodeBody?: "manual" } = {
    status: response.status,
    statusText: response.statusText,
    headers,
  };
  if (isManualEncodedResponse(response)) {
    init.encodeBody = "manual";
  }
  return new Response(response.body, init);
}

/**
 * A browser that still holds a page asks again with the page's `ETag`
 * (pages are `max-age=0, must-revalidate`). When nothing changed the answer
 * is 304 and no body, as on Vercel; OpenNext sends the whole page again.
 */
export function notModified(request: Request, response: Response): Response {
  if (
    response.status !== 200 ||
    (request.method !== "GET" && request.method !== "HEAD") ||
    !matchesEtag(
      request.headers.get("if-none-match"),
      response.headers.get("etag"),
    )
  )
    return response;
  void response.body?.cancel();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(null, { status: 304, headers });
}
