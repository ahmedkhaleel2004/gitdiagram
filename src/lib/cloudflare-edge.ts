import {
  buildBrowseSearchParams,
  normalizeBrowseQuery,
} from "../features/browse/catalog";
import { isUnknownComparePath } from "../features/compare/slugs";
import { isUnknownGuidePath } from "../features/situations/slugs";
import { RESERVED_FIRST_SEGMENTS } from "./proxy-rules";
import { sponsorRotationSlot } from "./sponsor-campaign";

// Pure helpers for the Cloudflare Worker entry (cloudflare/worker.ts). They
// make a request on Cloudflare look to the app like one on Vercel, so the
// route code is the same on both.

/** What Cloudflare knows about the caller (`request.cf`). */
export interface CloudflareGeo {
  country?: unknown;
  regionCode?: unknown;
  city?: unknown;
  latitude?: unknown;
  longitude?: unknown;
}

// Headers the platform owns. A caller's own copies are always dropped, so
// nobody can claim a place or an address.
const PLATFORM_HEADERS = [
  "x-vercel-ip-country",
  "x-vercel-ip-country-region",
  "x-vercel-ip-city",
  "x-vercel-ip-latitude",
  "x-vercel-ip-longitude",
  "x-vercel-ip-timezone",
  "x-vercel-ip-continent",
  "x-vercel-ip-postal-code",
  "x-vercel-forwarded-for",
  "x-vercel-deployment-url",
  "x-vercel-id",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "x-gitdiagram-warm",
];

const text = (value: unknown, pattern: RegExp): string =>
  typeof value === "string" && pattern.test(value) ? value : "";

/**
 * The request headers the app should see: the caller's, minus anything the
 * platform owns, plus Vercel-style geolocation and client-address headers
 * filled from Cloudflare's own knowledge of the connection.
 */
export function platformHeaders(
  incoming: Headers,
  cf: CloudflareGeo | undefined,
  url: URL,
): Headers {
  const headers = new Headers(incoming);
  for (const name of PLATFORM_HEADERS) headers.delete(name);
  // The same-origin guard reads these; they are the platform's to state.
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(/:$/, ""));
  // A request the site makes to itself (the warm-ups, over a service binding)
  // has no Host header. OpenNext takes the address of a background refresh
  // from it: without one it asks for "undefined/videos", fails six times and
  // blocks every visitor's own refresh of that page meanwhile.
  headers.set("host", url.host);

  const ip = incoming.get("cf-connecting-ip")?.trim();
  if (ip) {
    headers.set("x-forwarded-for", ip);
    headers.set("x-real-ip", ip);
  }

  // "T1" (Tor) and "XX" (unknown) are not countries.
  const country = text(cf?.country, /^[A-Z]{2}$/);
  if (country && country !== "XX" && country !== "T1")
    headers.set("x-vercel-ip-country", country);
  const region = text(cf?.regionCode, /^[A-Z0-9]{1,3}$/);
  if (region) headers.set("x-vercel-ip-country-region", region);
  // Vercel percent-encodes the city.
  if (typeof cf?.city === "string" && cf.city && cf.city.length <= 100)
    headers.set("x-vercel-ip-city", encodeURIComponent(cf.city));
  const latitude = text(cf?.latitude, /^-?\d{1,3}(?:\.\d+)?$/);
  const longitude = text(cf?.longitude, /^-?\d{1,3}(?:\.\d+)?$/);
  if (latitude && longitude) {
    headers.set("x-vercel-ip-latitude", latitude);
    headers.set("x-vercel-ip-longitude", longitude);
  }
  return headers;
}

/**
 * The Cache-Control a visitor should get. `s-maxage` (and the
 * stale-while-revalidate that goes with it) speaks to the platform's own
 * cache: Vercel's CDN consumes it and never sends it on, and on Cloudflare
 * OpenNext's cache has already acted on it. Left in, any proxy between the
 * site and the visitor could keep a page for that long.
 */
export function visitorCacheControl(value: string): string {
  const directives = value
    .split(",")
    .map((directive) => directive.trim())
    .filter(Boolean);
  if (!directives.some((directive) => /^s-maxage=/i.test(directive)))
    return value;
  const kept = directives.filter(
    (directive) => !/^(?:s-maxage|stale-while-revalidate)=/i.test(directive),
  );
  return kept.length ? kept.join(", ") : "public, max-age=0, must-revalidate";
}

/** Response headers only Vercel's CDN reads; it strips them, so do we. */
export const isPlatformResponseHeader = (name: string): boolean =>
  /^vercel-/i.test(name);

/**
 * Routes that run ffmpeg or Chromium, which a Worker cannot: the Worker hands
 * them to the render Container. `GET /api/video` and the other video routes
 * stay on the Worker. `/api/internal/diagram-layout` lays a public diagram
 * out in Chromium (src/server/diagram-layout/).
 */
export function isContainerPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return (
    path === "/api/video/generate" ||
    path === "/api/video/render" ||
    path === "/api/video/render/segment" ||
    path === DIAGRAM_LAYOUT_CONTAINER_PATH ||
    path === BROWSE_INDEX_DRAIN_PATH
  );
}

/** The internal route that lays diagrams out (asked for with CRON_SECRET). */
const DIAGRAM_LAYOUT_CONTAINER_PATH = "/api/internal/diagram-layout";

// During a rollout the container SDK can return a plain-text 500 instead
// of throwing, or Chromium can exit while the layout route is evaluating
// the diagram. Only this job can safely be replayed: it checks for a saved
// layout with the same chart hash and version before doing any work.
export async function interruptedLayout(
  pathname: string,
  response: Response,
): Promise<boolean> {
  if (
    response.status !== 500 ||
    pathname.replace(/\/+$/, "") !== DIAGRAM_LAYOUT_CONTAINER_PATH
  )
    return false;
  const message = await response
    .clone()
    .text()
    .catch(() => "");
  return (
    message === "Container suddenly disconnected, try again" ||
    message.startsWith("Error proxying request to container:") ||
    message.startsWith("Failed to start container:") ||
    message.includes("Protocol error (Runtime.callFunctionOn): Target closed")
  );
}

/**
 * The five-minute cron that writes the queued browse index entries (asked
 * for with CRON_SECRET). It runs on a render container: rewriting the whole
 * index takes more memory than a Worker isolate has.
 */
const BROWSE_INDEX_DRAIN_PATH = "/api/internal/browse-index/drain";

/** Container routes only the site itself asks for, with CRON_SECRET. */
export function isInternalContainerPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return (
    path === DIAGRAM_LAYOUT_CONTAINER_PATH || path === BROWSE_INDEX_DRAIN_PATH
  );
}

/**
 * What the Worker can answer for a container route without waking a
 * container (which costs a few seconds and bills while awake): the same
 * refusals the route itself gives, in the same order. Null means the request
 * goes to a container. Segment jobs are signed; their check is the router's.
 */
export function containerRefusal(
  method: string,
  pathname: string,
  origin: string | null,
  url: URL,
): { status: number; error?: string } | null {
  const path = pathname.replace(/\/+$/, "");
  // A GET (the cron), its bearer token checked by the Worker.
  if (path === BROWSE_INDEX_DRAIN_PATH)
    return method === "GET" ? null : { status: 405 };
  if (method !== "POST") return { status: 405 };
  if (path === "/api/video/render/segment") return null;
  // Its bearer token is checked by the Worker before a container wakes.
  if (path === DIAGRAM_LAYOUT_CONTAINER_PATH) return null;
  let sameOrigin = false;
  try {
    sameOrigin = origin !== null && new URL(origin).origin === url.origin;
  } catch {
    sameOrigin = false;
  }
  if (sameOrigin) return null;
  return {
    status: 403,
    error:
      path === "/api/video/generate"
        ? "Video generation must come from GitDiagram."
        : "Video downloads must come from GitDiagram.",
  };
}

/** The internal route each cron schedule in wrangler.jsonc calls. */
export const CRON_ROUTES: Record<string, string> = {
  // Keeps placed `gitdiagram-server` warm and refreshes its tiny in-memory
  // browse manifest and /videos catalog (~$0.21/mo in credits).
  "* * * * *": "/api/internal/warm",
  "*/5 * * * *": "/api/internal/browse-index/drain",
  "*/15 * * * *": "/api/internal/video-payments/sweep",
  "0 13 * * *": "/api/internal/ai-visibility",
  // The weekly prompt panel: every 10 minutes on Monday afternoons (UTC) until
  // the week's questions are answered; later firings do nothing. MON, not 1:
  // Cloudflare's day of week 1 is Sunday, which ran the panel on Sundays and
  // filed it under the week before (found 2026-11-23).
  "*/10 14-17 * * MON": "/api/internal/ai-panel",
  "30 7 * * *": "/api/internal/related-diagrams",
  "45 7 * * *": "/api/internal/architecture-hubs",
};

// ---------------------------------------------------------------------------
// The Vercel firewall's custom rules (config version 12, 2026-09-19), as far
// as a Worker can enforce them. The two "challenge" rules (hosting networks
// and two scraper browser signatures on repository pages) need Cloudflare's
// own challenge, so they are WAF rules on the zone, not code here.

/** A rate-limit binding in wrangler.jsonc: requests per 60 s per address. */
export type EdgeRateLimit =
  | "LIMIT_GENERATE_STREAM"
  | "LIMIT_GENERATE_CANCEL"
  | "LIMIT_DIAGRAM_STATE"
  | "LIMIT_VIDEO_START"
  | "LIMIT_REPO_PAGE";

const RATE_LIMITED_PATHS: Record<string, EdgeRateLimit> = {
  "/api/generate/stream": "LIMIT_GENERATE_STREAM", // 20 a minute
  "/api/generate/cancel": "LIMIT_GENERATE_CANCEL", // 60 a minute
  "/api/diagram-state": "LIMIT_DIAGRAM_STATE", // 120 a minute
  // Not a Vercel rule: these two wake a container, which bills while awake.
  // The routes' own limits (Redis) run inside it, so this one stands in
  // front. Far above what a person does (a video or an MP4 takes a minute).
  "/api/video/generate": "LIMIT_VIDEO_START", // 30 a minute
  "/api/video/render": "LIMIT_VIDEO_START",
};

/** A path as the router reads it: decoded, one slash at a time, none last. */
function routedPath(pathname: string): string {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Half an escape names no route.
  }
  return path.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
}

// First path segments that are the site's own, never a GitHub owner.
const OWN_FIRST_SEGMENTS = new Set([
  ...RESERVED_FIRST_SEGMENTS,
  "video-engine",
  "sponsors",
  "sponsor-previews",
  "og-fonts",
  // The diagram layout engine and its font (public/diagram-layout); no
  // GitHub account has the name.
  "diagram-layout",
  // The comparison pages (/compare/{tool}). GitHub reserves the name, so no
  // owner is called "compare".
  "compare",
  // The situation guides (/guides/{slug}). GitHub reserves this name too.
  "guides",
  // The architecture hubs (/architecture-examples/{hub}); no GitHub account
  // has the name.
  "architecture-examples",
]);

/**
 * `/owner/repo`, its social pictures and the addresses its Markdown is
 * rendered at (`/llms.txt`, `/llms.txt/{campaign}`).
 */
function isRepositoryRoute(pathname: string): boolean {
  const match =
    /^\/([^/]+)\/[^/]+(?:\/(?:opengraph-image|twitter-image|llms\.txt(?:\/[^/]+)?))?\/?$/.exec(
      pathname,
    );
  return Boolean(match?.[1] && !OWN_FIRST_SEGMENTS.has(match[1].toLowerCase()));
}

/**
 * Paths only vulnerability scanners ask for (`/wp-login.php`, `/.env`,
 * `/s3/.aws/config`, `/vendor/phpunit/.../eval-stdin.php`). The app would
 * answer each with its rendered 404 page, at 30 to 400 ms of billed CPU; the
 * Worker answers them itself. Nothing the site serves matches: its own
 * dot-folder is `.well-known`, and a repository page (`/owner/.github`,
 * `/owner/tool.php`) is two segments whose first is a GitHub name.
 */
export function isScannerPath(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  const [first] = segments;
  if (!first) return false;
  if (first.startsWith(".")) return first !== ".well-known";
  if (/\.(?:php\d?|aspx?|jsp|cgi|env)$/i.test(pathname))
    return segments.length !== 2;
  return (
    segments.length > 2 &&
    !OWN_FIRST_SEGMENTS.has(first.toLowerCase()) &&
    segments.some((segment) => segment.startsWith("."))
  );
}

export type EdgeDecision =
  { action: "missing" } | { action: "limit"; limit: EdgeRateLimit } | null;

/**
 * What the firewall does with a request before the app sees it.
 * `verifiedCrawler`: Cloudflare has confirmed the caller is a known search
 * engine or other good bot (`request.cf.verifiedBotCategory`).
 */
export function edgeDecision(
  pathname: string,
  verifiedCrawler = false,
): EdgeDecision {
  const limit = RATE_LIMITED_PATHS[routedPath(pathname)];
  if (limit) return { action: "limit", limit };
  if (
    isScannerPath(pathname) ||
    isUnknownComparePath(pathname) ||
    isUnknownGuidePath(pathname)
  )
    return { action: "missing" };
  // No crawler is refused by name. ClaudeBot, Amazonbot and Brightbot were
  // denied repository pages while those pages cost Vercel function time
  // (2026-07 to 2026-11). On Workers a page costs about 150 ms of CPU and two
  // R2 writes from the credits, and being read is how AI assistants learn
  // GitDiagram, so they get the per-address limit below like everyone else.
  // Not a Vercel rule. A repository page that is not cached yet costs a
  // render (about 150 ms of CPU) and two R2 writes, its Markdown is rendered
  // on every request, and there is no end of names to ask for. 120 a minute is
  // far above a person, and room for a classroom behind one address; search
  // engines Cloudflare has verified are never held back.
  if (!verifiedCrawler && isRepositoryRoute(pathname))
    return { action: "limit", limit: "LIMIT_REPO_PAGE" };
  return null;
}

// ---------------------------------------------------------------------------
// The shared cache for route answers. On Vercel a route handler that answers
// with `s-maxage` (or `CDN-Cache-Control`) is kept by the CDN and later
// requests never reach a function. On Cloudflare a Worker's answer is not
// cached by the CDN, so the Worker entry keeps such answers itself, in the
// Cache API of each location (cloudflare/worker.ts).

/** The named Cache API cache both Workers use for these answers. */
export const EDGE_ANSWERS_CACHE = "edge-answers";

/** A year: what "immutable" answers ask for, and the longest we keep one. */
const LONGEST_SECONDS = 365 * 24 * 60 * 60;

const directiveSeconds = (value: string, name: string): number | null => {
  const match = new RegExp(`(?:^|,)\\s*${name}=(\\d+)`, "i").exec(value);
  return match ? Math.min(Number(match[1]), LONGEST_SECONDS) : null;
};

/**
 * How long a shared cache may answer with this response: `fresh` seconds as
 * is, then `stale` more while a new copy is fetched. Null when it must not be
 * kept at all. `CDN-Cache-Control` wins over `Cache-Control: s-maxage`, as on
 * Vercel; a browser-only `max-age` is not a shared lifetime.
 */
export function sharedLifetime(
  status: number,
  headers: Headers,
): { fresh: number; stale: number } | null {
  if (status !== 200 || headers.has("set-cookie")) return null;
  const cacheControl = headers.get("cache-control") ?? "";
  if (/\b(?:private|no-store)\b/i.test(cacheControl)) return null;
  const cdn = headers.get("cdn-cache-control");
  if (cdn !== null && /\b(?:private|no-store)\b/i.test(cdn)) return null;
  const source = cdn ?? cacheControl;
  const fresh =
    directiveSeconds(source, "s-maxage") ??
    (cdn === null ? null : directiveSeconds(cdn, "max-age"));
  if (fresh === null || fresh <= 0) return null;
  return {
    fresh,
    stale: directiveSeconds(source, "stale-while-revalidate") ?? 0,
  };
}

/**
 * Whether a request may be answered from, and its answer kept in, the shared
 * cache: reads of API routes only. Pages and their pictures have Next.js's
 * own cache (with tag revalidation); a caller who sends credentials or asks
 * for part of a file gets the route itself.
 */
export function isSharedCacheRequest(
  method: string,
  pathname: string,
  headers: Headers,
): boolean {
  return (
    method === "GET" &&
    pathname.startsWith("/api/") &&
    !pathname.startsWith("/api/internal/") &&
    !pathname.startsWith("/api/admin/") &&
    !headers.has("authorization") &&
    !headers.has("range")
  );
}

// Matches Next.js's HTML-limited bots (which receive blocking <head> metadata
// rather than streamed metadata), search crawlers, and link-preview bots so
// they never share a streamed browser HTML cache entry.
const HTML_LIMITED_OR_BOT_UA_RE =
  /[\w-]-Google|Google-[\w-]|Googlebot(?!-)|Googlebot$|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight|\b(?:bot|crawler|spider|preview|unfurl|curl|wget|python-requests|go-http-client|oai-searchbot|chatgpt-user|claudebot|claude-user|perplexitybot|amazonbot|bytespider|telegrambot|embedly|outbrain|pinterest|meta-externalagent)\b/i;

/**
 * Header presented by internal/post-deploy warmers (value = `CRON_SECRET`) to
 * bypass `LIMIT_REPO_PAGE` while still populating every public cache tier.
 * Always stripped before forwarding to the server.
 */
export const WARM_SECRET_HEADER = "x-gitdiagram-warm";

/** Whether two secrets are equal, in the same time wherever they differ. */
export function sameText(given: string, wanted: string): boolean {
  if (given.length !== wanted.length) return false;
  let difference = 0;
  for (let index = 0; index < given.length; index += 1)
    difference |= given.charCodeAt(index) ^ wanted.charCodeAt(index);
  return difference === 0;
}

/** Constant-time verification of the warm-up bypass header. */
export function isAuthorizedWarmRequest(
  headers: Headers,
  cronSecret: string | undefined,
): boolean {
  const secret = cronSecret?.trim();
  const given = headers.get(WARM_SECRET_HEADER);
  return Boolean(secret && given && sameText(given, secret));
}

const POSTHOG_API_ORIGIN = "https://us.i.posthog.com";
const POSTHOG_ASSETS_ORIGIN = "https://us-assets.i.posthog.com";
const POSTHOG_PREFIX = "/phx9a";

/**
 * Target upstream URL for PostHog's first-party reverse proxy (`/phx9a/*`),
 * mirroring the rewrites in `next.config.js` so `gitdiagram-edge` can proxy
 * PostHog directly without waking the heavier `gitdiagram` Worker.
 */
export function posthogProxyUrl(url: URL): URL | null {
  const { pathname, search } = url;
  if (pathname !== POSTHOG_PREFIX && !pathname.startsWith(`${POSTHOG_PREFIX}/`))
    return null;
  const rest = pathname.slice(POSTHOG_PREFIX.length) || "/";
  // The path is assigned, never resolved against the origin: `//host/...`
  // would otherwise replace PostHog's host with any other.
  if (rest.startsWith("//") || rest.includes("\\")) return null;
  const origin =
    rest === "/static" || rest.startsWith("/static/")
      ? POSTHOG_ASSETS_ORIGIN
      : POSTHOG_API_ORIGIN;
  const target = new URL(origin);
  target.pathname = rest;
  target.search = search;
  return target.origin === origin ? target : null;
}

/**
 * The only request headers PostHog is sent: what its API reads (the body's
 * type and encoding, the browser, the page) and the visitor's address for
 * GeoIP. Nothing else leaves: no cookies (its API is cookieless; ours carry
 * sign-ins, the video visitor id, the preview's Access session), no
 * Authorization, no Cloudflare or warm-up headers.
 */
const POSTHOG_FORWARDED_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "content-encoding",
  "user-agent",
  "origin",
  "referer",
  "x-forwarded-for",
  "x-real-ip",
  "x-forwarded-host",
  "x-forwarded-proto",
] as const;

/** Request headers forwarded to PostHog from `gitdiagram-edge`. */
export function posthogProxyHeaders(
  incoming: Headers,
  cf: CloudflareGeo | undefined,
  url: URL,
): Headers {
  const platform = platformHeaders(incoming, cf, url);
  const headers = new Headers();
  for (const name of POSTHOG_FORWARDED_HEADERS) {
    const value = platform.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

export type BrowseEdgeVariant =
  | "html"
  | `${"rsc" | "rsc-prefetch" | `rsc-seg:${string}`}:${BrowseStateTreeClass}`;

type BrowseStateTreeClass = "root" | "from-other" | "from-browse";

/**
 * Classifies a Next.js App Router `Next-Router-State-Tree` header for `/browse`
 * into the three canonical render entrypoints produced by
 * `walkTreeWithFlightRouterState`:
 * - `"root"`: no tree (or root refetch) -> renders from root layout `""`;
 * - `"from-other"`: navigating from any non-`/browse` page -> skips root `""`,
 *   renders from `"browse"`;
 * - `"from-browse"`: navigating between `/browse` queries -> skips `""` and
 *   `"browse"`, renders from `"__PAGE__"`.
 * Returns null for `metadata-only`, malformed trees, or same-URL no-ops.
 */
function classifyBrowseStateTree(
  rawHeader: string | null,
  canonicalSearch: string,
): BrowseStateTreeClass | null {
  if (rawHeader === null || rawHeader.trim() === "") return "root";
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(rawHeader));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed[0] !== "") return null;
  if (parsed[3] === "metadata-only") return null;
  if (parsed[3] === "refetch") return "root";
  if (parsed[3] !== undefined && parsed[3] !== null) return null;

  const parallel = parsed[1];
  if (!parallel || typeof parallel !== "object") return null;
  const child = (parallel as Record<string, unknown>).children;
  if (!Array.isArray(child)) return null;
  if (child[3] === "metadata-only") return null;

  // Navigating from any page other than `/browse` (home, /videos, /owner/repo, etc.)
  // always starts rendering at the `"browse"` segment.
  if (child[0] !== "browse" || child[3] === "refetch") {
    return "from-other";
  }
  if (child[3] !== undefined && child[3] !== null) return null;

  // Already on `/browse`: Next.js walks to `"__PAGE__"` and re-renders when
  // the search string changed or an explicit refetch was requested.
  const browseParallel = child[1];
  if (!browseParallel || typeof browseParallel !== "object") return null;
  const pageChild = (browseParallel as Record<string, unknown>).children;
  if (!Array.isArray(pageChild) || pageChild[0] !== "__PAGE__") return null;
  if (pageChild[3] === "metadata-only") return null;
  if (pageChild[3] === "refetch") return "from-browse";
  if (pageChild[3] !== undefined && pageChild[3] !== null) return null;
  const targetSearch = canonicalSearch ? `?${canonicalSearch}` : "";
  const prevSearch = typeof pageChild[5] === "string" ? pageChild[5] : "";
  return prevSearch !== targetSearch ? "from-browse" : null;
}

const SAFE_SEGMENT_PREFETCH_RE = /^\/[A-Za-z0-9_./-]{0,127}$/;

/**
 * Classifies a cacheable `/browse` GET (plain browser HTML visit OR App Router
 * RSC navigation/prefetch) into its cache variant, or returns null when the
 * request must bypass the edge cache.
 */
export function browsePageEdgeVariant(
  method: string,
  url: URL,
  headers: Headers,
): BrowseEdgeVariant | null {
  if (method !== "GET") return null;
  if (url.pathname !== "/browse") return null;
  const userAgent = headers.get("user-agent") ?? "";
  if (!userAgent.trim() || HTML_LIMITED_OR_BOT_UA_RE.test(userAgent))
    return null;
  if (
    headers.has("next-action") ||
    headers.has("x-prerender-revalidate") ||
    headers.has("authorization") ||
    headers.has("range")
  )
    return null;
  const cookie = headers.get("cookie") ?? "";
  if (
    cookie.includes("__prerender_bypass") ||
    cookie.includes("__next_preview_data")
  )
    return null;

  const rsc = headers.get("rsc");
  if (rsc !== null && rsc !== "1") return null;
  const isRsc = rsc === "1";
  // Development refreshes, and every prefetch mode but the static one
  // (runtime prefetches render with the request's cookies): the server's.
  if (headers.has("next-hmr-refresh")) return null;
  const prefetch = headers.get("next-router-prefetch");
  if (prefetch !== null && prefetch !== NEXT_STATIC_PREFETCH) return null;

  const query = normalizeBrowseQuery({
    q: url.searchParams.get("q"),
    sort: url.searchParams.get("sort"),
    minStars: url.searchParams.get("minStars"),
    page: url.searchParams.get("page"),
  });
  const maxPage =
    query.sort === "recent_desc" && query.minStars === 0 ? 100 : 50;
  if (query.q !== "" || query.page > maxPage) return null;
  const canonicalSearch = buildBrowseSearchParams(query).toString();

  if (!isRsc) {
    if (
      headers.has("next-router-state-tree") ||
      headers.has("next-router-prefetch") ||
      headers.has("next-router-segment-prefetch")
    )
      return null;
    const actualSearch = url.search.startsWith("?") ? url.search.slice(1) : "";
    return actualSearch === canonicalSearch ? "html" : null;
  }

  // For RSC navigations, Next.js appends `_rsc=<hash>` as a cache-buster;
  // strip only `_rsc` before enforcing exact canonical browse parameters.
  const withoutRsc = new URLSearchParams();
  for (const [name, value] of url.searchParams.entries()) {
    if (name !== "_rsc") withoutRsc.append(name, value);
  }
  if (withoutRsc.toString() !== canonicalSearch) return null;

  const treeClass = classifyBrowseStateTree(
    headers.get("next-router-state-tree"),
    canonicalSearch,
  );
  if (!treeClass) return null;

  const seg = headers.get("next-router-segment-prefetch");
  if (seg !== null) {
    // Next only asks for a segment with the static prefetch mode.
    if (
      prefetch !== NEXT_STATIC_PREFETCH ||
      !SAFE_SEGMENT_PREFETCH_RE.test(seg)
    )
      return null;
    return `rsc-seg:${seg}:${treeClass}`;
  }
  if (prefetch === NEXT_STATIC_PREFETCH) {
    return `rsc-prefetch:${treeClass}`;
  }
  return `rsc:${treeClass}`;
}

/** `Next-Router-Prefetch: 1`, the only prefetch mode a shared cache keeps. */
const NEXT_STATIC_PREFETCH = "1";

/**
 * The `_rsc` value Next.js 16.5 expects on an RSC request with these headers
 * (`computeCacheBustingSearchParam` and its legacy short form): a hash of the
 * prefetch mode, segment, router state tree and Next-Url. Next answers a
 * request whose `_rsc` does not match with a 307 to the right one, so a
 * shared cache only answers one that matches, and warmers send it.
 */
export async function nextRscCacheBuster(
  headers: Headers,
): Promise<{ hash: string; legacy: string }> {
  const raw = headers.get("next-router-prefetch");
  const prefetch =
    raw === "1" || raw === "2" || raw === "3" || raw === "4" ? raw : null;
  const segment = headers.get("next-router-segment-prefetch");
  const tree = headers.get("next-router-state-tree");
  const nextUrl = headers.get("next-url");
  if (
    prefetch === null &&
    segment === null &&
    tree === null &&
    nextUrl === null
  )
    return { hash: "", legacy: "" };
  const input = [
    prefetch ?? "0",
    segment ?? "0",
    tree ?? "0",
    nextUrl ?? "0",
  ].join(",");
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)),
  ).subarray(0, 12);
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  const hash = btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  // Next's `hexHash`: 32-bit djb2, base 36, 5 characters.
  let djb2 = 5381;
  for (let index = 0; index < input.length; index += 1)
    djb2 = ((djb2 << 5) + djb2 + input.charCodeAt(index)) & 0xffffffff;
  return { hash, legacy: (djb2 >>> 0).toString(36).slice(0, 5) };
}

/** Whether an RSC request carries the `_rsc` Next.js would accept for it. */
export async function hasValidRscCacheBuster(
  url: URL,
  headers: Headers,
): Promise<boolean> {
  const given = url.searchParams.get("_rsc");
  if (given === null) return false;
  const expected = await nextRscCacheBuster(headers);
  return given === expected.hash || (given !== "" && given === expected.legacy);
}

/**
 * Whether a request is a plain HTML visit or App Router RSC navigation to
 * `/browse` whose response can be kept in `EDGE_ANSWERS_CACHE` (and KV):
 * only browser visits to exact canonical unfiltered URLs within the cacheable
 * page cap (no extra/tracking query params other than Next's `_rsc` on RSC
 * requests, no aliases, no bots/crawlers, no auth/preview bypass).
 */
export function isEdgeCachedBrowsePage(
  method: string,
  url: URL,
  headers: Headers,
): boolean {
  return browsePageEdgeVariant(method, url, headers) !== null;
}

/**
 * Cache key for a `/browse` HTML or RSC response, scoped by build id (so a
 * deploy never serves the previous release's HTML/RSC), paid sponsor rotation
 * slot (so cached pages never outlive their sponsor slot), and variant.
 */
export function browsePageEdgeKey(
  url: URL,
  options: {
    buildId: string;
    now?: number;
    sponsorSlot?: string;
    variant?: BrowseEdgeVariant;
  },
): string {
  const query = normalizeBrowseQuery({
    q: url.searchParams.get("q"),
    sort: url.searchParams.get("sort"),
    minStars: url.searchParams.get("minStars"),
    page: url.searchParams.get("page"),
  });
  const params = buildBrowseSearchParams(query).toString();
  const slot =
    options.sponsorSlot ?? sponsorRotationSlot(options.now ?? Date.now()).key;
  const variantPrefix =
    options.variant && options.variant !== "html"
      ? `/${encodeURIComponent(options.variant)}`
      : "";
  return `http://edge-answers.local/${url.host}/${encodeURIComponent(options.buildId)}/${encodeURIComponent(slot)}${variantPrefix}/browse${params ? `?${params}` : ""}`;
}

/**
 * Whether `gitdiagram-edge` may bypass `gitdiagram` (the site Worker) and go
 * straight to `gitdiagram-server` on a page-cache miss. Edge-cached `/browse`
 * pages (including newest-first pages 1–50) always go through the site Worker
 * on a miss so `withEdgeAnswers` populates `EDGE_ANSWERS_CACHE`.
 */
export function edgeMayGoDirectToServer(
  method: string,
  url: URL,
  headers: Headers,
): boolean {
  return (
    isPagePath(url.pathname) &&
    !runsWhereTheVisitorIs(method, url) &&
    !isEdgeCachedBrowsePage(method, url, headers)
  );
}

/**
 * The address an answer is kept under: the host, the path and the query with
 * its parameters in order (so `?a=1&b=2` and `?b=2&a=1` share a copy).
 */
export function edgeAnswerKey(url: URL): string {
  const query = [...url.searchParams.entries()]
    .sort(([a, x], [b, y]) =>
      a === b ? x.localeCompare(y) : a.localeCompare(b),
    )
    .map(
      ([name, value]) =>
        `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
    )
    .join("&");
  return `http://edge-answers.local/${url.host}${url.pathname}${query ? `?${query}` : ""}`;
}

/**
 * The answer of GET /api/analytics-context: the caller's coarse place, from
 * the platform's geolocation headers (never the address itself). One function
 * for the route and for the Worker entry, which answers this call itself.
 */
export function analyticsContext(headers: {
  get(name: string): string | null;
}) {
  const country = headers.get("x-vercel-ip-country") ?? "";
  const region = headers.get("x-vercel-ip-country-region") ?? "";
  return {
    country: /^[A-Z]{2}$/.test(country) ? country : "",
    region: /^[A-Z0-9]{1,3}$/.test(region) ? region : "",
  };
}

/**
 * Every credential cookie is named `gitdiagram_…` (a pasted OpenAI key or
 * GitHub token, a GitHub sign-in; src/server/http/request-credentials.ts):
 * a caller holding any such cookie is never answered here, including one
 * added later.
 */
const CREDENTIAL_COOKIE_PREFIX = "gitdiagram_";

const ANONYMOUS_CREDENTIAL_STATUS = {
  ok: true,
  credentials: {
    openaiApiKeyConfigured: false,
    githubPatConfigured: false,
    githubAppConnected: false,
    githubLogin: null,
  },
} as const;

/**
 * Fast edge answer for anonymous `POST /api/credentials` (`{"action":"status"}`),
 * which every repository page calls on mount. When the caller has none of the
 * credential cookies, passes the same-origin check, and asks strictly for
 * status, answer at the visitor's edge instead of crossing to the placed
 * server. Anything else (cookies present, set/clear actions, cross-origin,
 * invalid body) returns null so the origin route handles it untouched.
 */
export async function anonymousCredentialStatusAnswer(
  request: Request,
  url: URL,
): Promise<Response | null> {
  if (request.method !== "POST") return null;
  if (url.pathname.replace(/\/+$/, "") !== "/api/credentials") return null;
  const cookie = request.headers.get("cookie") ?? "";
  if (
    cookie
      .split(";")
      .some((pair) => pair.trim().startsWith(CREDENTIAL_COOKIE_PREFIX))
  )
    return null;
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    if (new URL(origin).origin !== url.origin) return null;
  } catch {
    return null;
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") return null;
  // As the route itself requires (parseSameOriginJsonRequest).
  const contentType = request.headers.get("content-type");
  if (
    contentType?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
  )
    return null;
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > 4096) return null;
  let text: string;
  try {
    text = await request.clone().text();
  } catch {
    return null;
  }
  if (!text || text.length > 4096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 1 ||
    (parsed as { action?: unknown }).action !== "status"
  ) {
    return null;
  }
  return Response.json(ANONYMOUS_CREDENTIAL_STATUS, {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * Whether a response with this `ETag` is what the caller already holds, by
 * its `If-None-Match` (weak comparison, as conditional GETs use: the CDN
 * turns a strong tag into a weak one when it compresses).
 */
export function matchesEtag(
  ifNoneMatch: string | null,
  etag: string | null,
): boolean {
  if (!ifNoneMatch || !etag) return false;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  const wanted = opaque(etag);
  if (!/^"[^"]*"$/.test(wanted)) return false;
  return ifNoneMatch
    .split(",")
    .some((tag) => tag.trim() === "*" || opaque(tag) === wanted);
}

/**
 * Whether a request runs in the copy of the server Worker that is where the
 * visitor is (`gitdiagram-server-local`) instead of the one next to the data
 * (`gitdiagram-server`). A Worker isolate that passes 128 MB is killed with
 * every request it is running, and the placed server's few isolates run
 * everything at once, so what is long or heavy stays out of them:
 *
 * - a diagram run: a stream open for 10 to 60 s, which a dying isolate cuts;
 * - whatever loads the whole browse index (170,000 entries, tens of MB once
 *   parsed, kept in the isolate): the MCP server's search, the sitemaps, and
 *   the cron that rewrites the index;
 * - the other crons.
 *
 * Each location's isolates of the local copy run one or two requests at a
 * time, as the whole site did before it was split.
 */
export function runsWhereTheVisitorIs(method: string, url: URL): boolean {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/api/generate/stream") return method === "POST";
  if (path === "/api/internal/warm") return false;
  if (path.startsWith("/api/internal/")) return true;
  if (path === "/mcp" || /^\/sitemap[/-]/.test(path)) return true;
  // Browse pages and searches run on the warm placed server: the manifest
  // answers the plain lists, and the whole index is read there only as its
  // compact copy (about 25 MB, src/features/browse/compact-index.ts). Until
  // storage has that copy, the placed server asks the local copy for what
  // its manifest lacks (RUN_LOCAL_HEADER), never reading the JSON index.
  return false;
}

/**
 * On a request for a browse page or `/api/browse-index`: run it in
 * `gitdiagram-server-local`. The placed server asks this way for what its
 * small manifest cannot answer (src/server/browse-index-cache.ts), so the
 * whole index is never read there. A visitor sending it only moves their own
 * request to the copy where they are.
 */
export const RUN_LOCAL_HEADER = "x-gitdiagram-run-local";

export function asksToRunLocal(
  method: string,
  url: URL,
  headers: Headers,
): boolean {
  const path = url.pathname.replace(/\/+$/, "");
  return (
    (method === "GET" || method === "HEAD") &&
    (path === "/browse" || path === "/api/browse-index") &&
    headers.get(RUN_LOCAL_HEADER) === "1"
  );
}

// The browse-index pages whose repositories the site's Worker keeps warm
// (cloudflare/worker.ts): Relevance 1-50, Most stars 1-50, Newest 1-44 (the
// small manifest's lists), about 2,000 distinct repositories.
const WARM_INDEX_PAGES = 144;
// After a deploy (a new build: every page cache is empty) the every-minute
// cron warms them all at once, twelve index pages a minute for twelve
// minutes: about 250 page renders a minute, well inside one invocation's
// subrequests.
const DEPLOY_WARM_MINUTES = 12;
const DEPLOY_WARM_PAGES_PER_MINUTE = WARM_INDEX_PAGES / DEPLOY_WARM_MINUTES;

/** Extra production warming automatically ends before the startup credits expire. */
export function warmSchedule(
  cron: string,
  origin: string | undefined,
  until: string | undefined,
  now = Date.now(),
) {
  const accelerated =
    origin === "https://gitdiagram.com" && now < Date.parse(until ?? "");
  const every = accelerated ? 1 : 5;
  const count = accelerated ? 1 : 2;
  const tick = Math.floor(now / (every * 60_000));
  const first = (tick * count) % WARM_INDEX_PAGES;
  const due = cron === (accelerated ? "* * * * *" : "*/5 * * * *");
  return {
    accelerated,
    indexPaths: due
      ? Array.from({ length: count }, (_, offset) =>
          warmIndexPage(first + offset),
        )
      : [],
  };
}

/** Only public repository paths may be constructed from catalog results. */
export function warmRepositoryPath(
  owner: unknown,
  repo: unknown,
): string | null {
  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,38}$/i.test(owner) ||
    !/^[a-z0-9._-]{1,100}$/i.test(repo) ||
    repo === "." ||
    repo === ".." ||
    OWN_FIRST_SEGMENTS.has(owner.toLowerCase())
  )
    return null;
  return `/${owner}/${repo}`.toLowerCase();
}

/** The `idx`th (0 to 143) browse-index page of the warm set. */
function warmIndexPage(idx: number): string {
  if (idx < 50) return `/api/browse-index?page=${idx + 1}`;
  if (idx < 100) return `/api/browse-index?sort=stars_desc&page=${idx - 49}`;
  return `/api/browse-index?sort=recent_desc&page=${idx - 99}`;
}

/**
 * Which minute after this version of the site's Worker was uploaded
 * (`version_metadata`) it is, during the first DEPLOY_WARM_MINUTES: the
 * every-minute cron warms that minute's share of the repositories. Null
 * when this minute warms nothing.
 */
export function deployWarmMinute(
  uploadedAt: string | undefined,
  now = Date.now(),
): number | null {
  const at = uploadedAt ? Date.parse(uploadedAt) : NaN;
  if (!Number.isFinite(at)) return null;
  const minute = Math.floor((now - at) / 60_000);
  return minute >= 0 && minute < DEPLOY_WARM_MINUTES ? minute : null;
}

/** The browse-index pages a minute after a deploy warms the repositories of. */
export function deployWarmIndexPages(minute: number): string[] {
  const first = minute * DEPLOY_WARM_PAGES_PER_MINUTE;
  return Array.from({ length: DEPLOY_WARM_PAGES_PER_MINUTE }, (_, offset) =>
    warmIndexPage(first + offset),
  );
}

/**
 * Whether a path has the shape of one of the site's pages: the home page, a
 * single name without a dot (`/videos`, `/browse`), a repository
 * (`/owner/repo`) or its watch page. The edge Worker sends such a request
 * straight to the placed server when it has no copy of the page; pictures,
 * text files and everything else go through the site's Worker.
 */
export function isPagePath(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return true;
  if (segments.length === 1) return !segments[0]!.includes(".");
  if (segments.length === 2) return true;
  return segments.length === 3 && segments[2] === "video";
}
