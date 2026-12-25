import { stateRequest, type StateNamespace } from "../src/lib/runtime-state";
// The site's entry on Cloudflare Workers: the small Worker every request
// reaches first (`gitdiagram`, wrangler.jsonc). It holds OpenNext's routing
// layer (`bun run cf:build` writes .open-next/): the proxy, redirects, and
// the page cache, so a cached page is answered here. Everything that needs
// the Next.js server goes on to a second Worker, `gitdiagram-server`
// (cloudflare/server.ts), over a service binding. The split is for start-up
// time: a new isolate of this Worker loads about 0.3 MB of script, the server
// about 32 MB, and most requests (cached pages, static files' neighbours, the
// analytics proxy) never need the server.
//
// Around that it does what Vercel's platform did: geolocation and
// client-address headers, the firewall, cron, and the hand-off of
// ffmpeg/Chromium routes to the render Container.
//
// Not part of the Vercel build; wrangler bundles it. The root tsconfig skips
// this folder: .open-next only exists after a build.

import { handleImageRequest } from "../.open-next/cloudflare/images.js";
import { runWithCloudflareRequestContext } from "../.open-next/cloudflare/init.js";
import { handler as routingLayer } from "../.open-next/middleware/handler.mjs";
// next.config.js headers for every path (scripts/cf-asset-headers.mjs).
import build from "../.open-next/build.json";
import siteHeaders from "../.open-next/site-headers.json";
import { agentFetchCommands } from "../src/lib/agent-families";
import {
  SPONSOR_ANSWER_HEADERS,
  sponsorAnswer,
} from "../src/lib/sponsor-campaign";
import {
  BROWSE_SEARCH_PATH,
  CRON_ROUTES,
  WARM_SECRET_HEADER,
  asksToRunLocal,
  deployWarmIndexPages,
  deployWarmMinute,
  nextRscCacheBuster,
  warmRepositoryPath,
  warmSchedule,
  analyticsContext,
  containerRefusal,
  edgeDecision,
  isAuthorizedWarmRequest,
  isContainerPath,
  isInternalContainerPath,
  runsWhereTheVisitorIs,
  isPlatformResponseHeader,
  matchesEtag,
  platformHeaders,
  visitorCacheControl,
  type CloudflareGeo,
  type EdgeRateLimit,
} from "../src/lib/cloudflare-edge";

import {
  ENTRY_ENCODING,
  ENTRY_WANTED,
  UNROUTED,
  cacheTimings,
  isManualEncodedResponse,
  keepEntryFromServer,
  markTiming,
  setRouteCache,
  takeWantedEntry,
  type KvNamespace,
  type RouteCacheManifest,
} from "../src/lib/colo-cache";
import { isNoindexRepositoryPath } from "../src/lib/noindex-repos";
import { entersProxy, proxyDecision } from "../src/lib/proxy-rules";

import {
  forwardToRender,
  keepContainersAwake,
  warmContainers,
  type RenderEnv,
} from "../workers/render/src/container";

import { browseSearch, type BrowseSearchEnv } from "./browse-search";
import { withEdgeAnswers } from "./edge-answers";
import "./outgoing-fetch";

// Read by src/lib/colo-cache.ts: this Worker only routes and answers
// cached pages.
(
  globalThis as { __GITDIAGRAM_ROUTING_WORKER__?: boolean }
).__GITDIAGRAM_ROUTING_WORKER__ = true;
setRouteCache(
  (build as { buildId: string; routeCache?: RouteCacheManifest | null })
    .routeCache,
);

// OpenNext's Durable Objects: the revalidation queue and the tag cache. They
// live in this Worker so that waking one loads the small script.
export { DOQueueHandler } from "../.open-next/.build/durable-objects/queue.js";
export { DOShardedTagCache } from "../.open-next/.build/durable-objects/sharded-tag-cache.js";
// Model API calls sent as the server's own (wrangler.jsonc: US_RELAY).
export { UsRelay } from "./us-relay";
// The loaded copy of the browse index that answers searches.
export { BrowseSearch } from "./browse-search";
// The render containers' Durable Object classes (wrangler.jsonc binds them).
export {
  GenerateContainer,
  RenderContainer,
} from "../workers/render/src/container";

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

type RateLimits = { [Name in EdgeRateLimit]?: RateLimit };

// RenderEnv: the render containers' bindings (RENDER, GENERATE) and settings.
interface Env extends RateLimits, RenderEnv, BrowseSearchEnv {
  WORKER_SELF_REFERENCE: Fetcher;
  /** The Next.js server (cloudflare/server.ts, Worker `gitdiagram-server`). */
  SERVER: Fetcher;
  /**
   * The same server where the visitor is (`gitdiagram-server-local`), for
   * what is long or heavy: see `runsWhereTheVisitorIs`.
   */
  SERVER_LOCAL?: Fetcher;
  /** Global second-tier page cache in Workers KV (pre-compressed). */
  PAGE_CACHE_KV?: KvNamespace;
  /**
   * The server version uploaded with this version of the Worker, as a
   * Cloudflare-Workers-Version-Overrides value (scripts/cf-deploy.sh). While
   * a deploy is rolling out, requests are pinned to it so routing and
   * rendering come from the same build.
   */
  SERVER_VERSION_OVERRIDE?: string;
  SPONSOR_PREVIEW_CAMPAIGN?: string;
  RUNTIME_STATE?: StateNamespace;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  SITE_ORIGIN?: string;
  WARM_UNTIL?: string;
  /** "1" on the branch preview: no diagram or video is made there. */
  PREVIEW_READ_ONLY?: string;
  /** This version's id and upload time (`version_metadata`). */
  CF_VERSION_METADATA?: { id?: string; timestamp?: string };
}

const PREVIEW_BLOCKED_WRITES =
  /^\/api\/(?:generate\/stream|video\/(?:generate|checkout|render))\/?$/;

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const SITE_HOSTNAME = "gitdiagram.com";
/** The cron whose every run also checks for a new container image to warm. */
const WARM_CRON = "*/5 * * * *";

// Core pages and APIs refreshed every minute during the credit window,
// every five minutes otherwise. Keep the existing freshness limits.
const HOT_WARM_PAGES = [
  "/",
  "/browse",
  "/browse?sort=stars_desc",
  "/browse?sort=recent_desc",
  "/videos",
  "/reels",
  "/advertise",
  "/most-starred-repositories",
  "/architecture-examples",
  "/visualize-codebase",
  "/best-codebase-visualization-tools",
  "/fastapi/fastapi",
  "/ahmedkhaleel2004/gitdiagram",
  "/pallets/flask",
  "/monkeytypegame/monkeytype",
] as const;

const HOT_WARM_APIS = [
  "/api/browse-index",
  "/api/browse-index?sort=stars_desc",
  "/api/browse-index?sort=recent_desc",
  "/api/video/catalog",
] as const;

const HOT_BROWSE_RSC_PATHS = [
  "/browse",
  "/browse?sort=stars_desc",
  "/browse?sort=recent_desc",
] as const;

const WARM_BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// Canonical state tree for navigating to /browse from any other page (home, repo, videos).
const BROWSE_FROM_OTHER_TREE = encodeURIComponent(
  JSON.stringify(["", { children: ["__PAGE__", {}, null, null] }, null, null]),
);
/** What a warm request must come back as to have warmed anything. */
type WarmKind = "html" | "rsc" | "json";
const WARM_CONTENT_TYPES: Record<WarmKind, string> = {
  html: "text/html",
  rsc: "text/x-component",
  json: "application/json",
};

interface WarmTally {
  ok: number;
  failed: number;
  failures: string[];
}

/**
 * Asks this Worker for a page as a browser would, with the warm-up secret
 * (the per-address limit does not apply). Counted as warmed only when the
 * answer is a 200 of the expected type: a redirect or an error page warmed
 * nothing. Returns the response's JSON when `json` is asked for.
 */
async function warmOne(
  env: Env,
  origin: string,
  tally: WarmTally,
  path: string,
  kind: WarmKind,
  extra: Record<string, string> = {},
): Promise<unknown> {
  const url = new URL(path, origin);
  if (url.origin !== new URL(origin).origin)
    throw new Error("Unexpected warm origin");
  const headers = new Headers({
    "user-agent": WARM_BROWSER_UA,
    ...extra,
  });
  if (env.CRON_SECRET) headers.set(WARM_SECRET_HEADER, env.CRON_SECRET);
  // An RSC request carries the `_rsc` Next.js expects, or it is redirected.
  if (kind === "rsc")
    url.searchParams.set("_rsc", (await nextRscCacheBuster(headers)).hash);
  let status = 0;
  let type = "";
  try {
    const response = await env.WORKER_SELF_REFERENCE.fetch(
      new Request(url, { headers, redirect: "manual" }),
    );
    status = response.status;
    type = response.headers.get("content-type") ?? "";
    if (status === 200 && type.startsWith(WARM_CONTENT_TYPES[kind])) {
      const data: unknown = kind === "json" ? await response.json() : null;
      if (kind !== "json") await response.body?.cancel();
      tally.ok += 1;
      return data;
    }
    await response.body?.cancel();
  } catch (error) {
    type = error instanceof Error ? error.message.slice(0, 80) : "unknown";
  }
  tally.failed += 1;
  if (tally.failures.length < 5)
    tally.failures.push(`${path} ${kind} ${status} ${type}`);
  return null;
}

async function inBatches<T>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += size)
    await Promise.allSettled(items.slice(i, i + size).map(work));
}

type WarmRepo = { username?: unknown; repo?: unknown };

/** Collect public links from the same responses used to warm the catalogs. */
async function warmPages(
  env: Env,
  origin: string,
  indexPaths: string[],
  core: boolean,
  accelerated: boolean,
  deployMinute: number | null,
  recent: Promise<WarmRepo[]>,
): Promise<void> {
  const startedAt = Date.now();
  const tally: WarmTally = { ok: 0, failed: 0, failures: [] };
  const paths = new Set<string>();
  const backlog = new Set<string>();
  if (core) {
    await inBatches(HOT_WARM_PAGES, 4, (path) =>
      warmOne(env, origin, tally, path, "html"),
    );
    await inBatches(HOT_BROWSE_RSC_PATHS, 4, (path) =>
      warmOne(env, origin, tally, path, "rsc", {
        rsc: "1",
        "next-router-state-tree": BROWSE_FROM_OTHER_TREE,
      }),
    );
    if (accelerated) {
      // The public listing can lag the underlying manifest by minutes.
      for (const item of await recent) {
        const path = warmRepositoryPath(item?.username, item?.repo);
        if (path) paths.add(path);
      }
      paths.add("/facebook/react/video");
      paths.add("/ahmedkhaleel2004/gitdiagram/video");
    }
  }
  const apis = new Set(core ? [...HOT_WARM_APIS, ...indexPaths] : indexPaths);
  if (accelerated) apis.add("/api/video/catalog?sort=stars_desc");
  await inBatches([...apis], 4, async (api) => {
    const data = (await warmOne(env, origin, tally, api, "json")) as {
      items?: WarmRepo[];
      cards?: Array<{ owner?: unknown; repo?: unknown }>;
    } | null;
    // Follow the first screen of each sort as listings rotate, plus every
    // repo in the rolling slice. Deduplicate across sorts and deploy jobs.
    const rolling = indexPaths.includes(api);
    const items = data?.items ?? [];
    for (const item of rolling ? items : items.slice(0, accelerated ? 8 : 0)) {
      const path = warmRepositoryPath(item?.username, item?.repo);
      if (path) (rolling ? backlog : paths).add(path);
    }
    if (accelerated) {
      for (const card of data?.cards?.slice(0, 24) ?? []) {
        const path = warmRepositoryPath(card?.owner, card?.repo);
        if (path) paths.add(`${path}/video`);
      }
    }
  });
  // A deploy can take minutes to render its hundreds of lower-ranked
  // pages. Keep them behind the first screens even if their APIs won the race.
  for (const path of backlog) paths.add(path);
  if (core) {
    for (const path of HOT_WARM_PAGES) paths.delete(path);
  }
  await inBatches([...paths], 5, (path) =>
    warmOne(env, origin, tally, path, "html"),
  );
  logWarm(
    deployMinute === null ? "rolling" : `deploy:${deployMinute}`,
    tally,
    startedAt,
  );
}

function logWarm(kind: string, tally: WarmTally, startedAt: number): void {
  const line = JSON.stringify({
    event: "pages.warmed",
    kind,
    ok: tally.ok,
    failed: tally.failed,
    failures: tally.failures,
    elapsed_ms: Date.now() - startedAt,
  });
  if (tally.failed) console.error(line);
  else console.log(line);
}

const IMAGE_PATH = "/_next/image";

/**
 * Counts a page fetch by a known crawler or AI agent (one Redis pipeline,
 * after the response; src/server/visibility/agent-fetch.ts does the same on
 * the server). Never throws and never slows the answer.
 */
function countAgentFetch(
  env: Env,
  ctx: Context,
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
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(5_000),
    }).then(
      (response) => response.body?.cancel(),
      () => undefined,
    ),
  );
}

/**
 * The Next.js proxy (src/proxy.ts), which the Cloudflare build leaves out
 * (scripts/cf-drop-proxy.mjs): the same rules, applied here. Returns the
 * proxy's own answer, or the request to route (rewritten for the Markdown
 * twin of a repository page).
 */
function proxied(
  request: Request,
  env: Env,
  ctx: Context,
  url: URL,
): Request | Response {
  if (!entersProxy(url.pathname, request.headers)) return request;
  const { decision, surface } = proxyDecision(
    request.method,
    url.pathname,
    request.headers,
  );
  if (decision.action === "reject")
    return new Response(null, {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  if (surface !== null)
    countAgentFetch(env, ctx, request.headers.get("user-agent"), surface);
  if (decision.action === "next") return request;
  const target = new URL(url);
  target.pathname = decision.pathname;
  return decision.action === "redirect"
    ? new Response(null, {
        status: 308,
        headers: { Location: `${target.pathname}${target.search}` },
      })
    : new Request(target, request);
}

/**
 * Two calls every page makes that need nothing the server has: the sponsor
 * on show (the clock) and the visitor's coarse place (the request). Answered
 * here they cost no trip to the server Worker; the routes
 * (src/app/api/sponsor, src/app/api/analytics-context) share the functions.
 */
function answeredHere(request: Request, env: Env, url: URL): Response | null {
  if (request.method !== "GET") return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (path === "/api/sponsor")
    return Response.json(
      sponsorAnswer(url.hostname, Date.now(), env.SPONSOR_PREVIEW_CAMPAIGN),
      { headers: SPONSOR_ANSWER_HEADERS },
    );
  if (path === "/api/analytics-context")
    return Response.json(analyticsContext(request.headers), {
      headers: { "Cache-Control": "private, no-store" },
    });
  return null;
}

/**
 * The app: the proxy's rules, then OpenNext's routing layer, which answers
 * what it can by itself (redirects, rewrites to PostHog, cached pages); what
 * is left is a request for the Next.js server.
 */
const handler = {
  fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    return runWithCloudflareRequestContext(request, env, ctx, async () => {
      const url = new URL(request.url);
      // next/image's default loader (the sponsor pictures on /advertise).
      if (url.pathname === IMAGE_PATH)
        return handleImageRequest(url, request.headers, env);
      const incoming = proxied(request, env, ctx, url);
      if (incoming instanceof Response) return incoming;
      const routed = await routingLayer(incoming, env, ctx);
      if (routed instanceof Response) return routed;
      // `cf` (the visitor's place and network) goes along by name: server
      // code reads it (src/server/model-fetch.ts).
      const toServer = async (
        routedRequest: Request,
        entryWanted?: string,
      ): Promise<Response> => {
        const forwarded = new Request(routedRequest, {
          redirect: "manual",
          cf: (request as Request & { cf?: object }).cf,
        } as RequestInit);
        if (env.SERVER_VERSION_OVERRIDE)
          forwarded.headers.set(
            "Cloudflare-Workers-Version-Overrides",
            env.SERVER_VERSION_OVERRIDE,
          );
        // Only this Worker says which entry it wants, never a visitor.
        if (entryWanted) forwarded.headers.set(ENTRY_WANTED, entryWanted);
        else forwarded.headers.delete(ENTRY_WANTED);
        // Routed here; a visitor's own copy of this header means nothing.
        forwarded.headers.delete(UNROUTED);
        // Long or memory-heavy work stays out of the placed server.
        if (runsWhereTheVisitorIs(request.method, url))
          return (env.SERVER_LOCAL ?? env.SERVER).fetch(forwarded);
        // A browse page the placed server's manifest lacks (it asks for it
        // so: src/server/browse-index-cache.ts). Never back to the placed
        // server, which would only ask again.
        if (asksToRunLocal(request.method, url, request.headers)) {
          if (env.SERVER_LOCAL) return env.SERVER_LOCAL.fetch(forwarded);
          console.error(
            JSON.stringify({
              event: "server.no_local_copy",
              path: url.pathname,
            }),
          );
          return Response.json(
            { error: "Browse index unavailable." },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }
        // A read can be asked twice. When the server's isolate dies under
        // the request (out of memory: Cloudflare ends everything it was
        // running) the answer is an error or a bare 503; the second try
        // lands in a new isolate.
        const retryable = request.method === "GET" || request.method === "HEAD";
        try {
          const answer = await env.SERVER.fetch(
            retryable ? forwarded.clone() : forwarded,
          );
          if (!retryable || answer.status !== 503) return answer;
          void answer.body?.cancel();
        } catch (error) {
          if (!retryable) throw error;
        }
        console.warn(
          JSON.stringify({ event: "server.retried", path: url.pathname }),
        );
        return env.SERVER.fetch(forwarded);
      };
      // The page cache found no copy of this page in this location
      // (src/lib/colo-cache.ts): the server may answer with its entry
      // instead of a page.
      const entryWanted =
        request.method === "GET" ? takeWantedEntry(ctx) : undefined;
      if (!entryWanted) return toServer(routed);
      const askedAt = Date.now();
      const answer = await toServer(routed, entryWanted);
      if (!answer.headers.has(ENTRY_ENCODING)) return answer;
      const kept = await keepEntryFromServer(ctx, entryWanted, answer);
      markTiming(ctx, "origin", Date.now() - askedAt);
      // With the entry here, the routing layer answers the request itself.
      const again = kept ? await routingLayer(incoming, env, ctx) : routed;
      if (again instanceof Response) return again;
      takeWantedEntry(ctx);
      return toServer(again);
    });
  },
};

/**
 * The app's response as Vercel would have passed it on: without the cache
 * directives and headers meant for the platform, and with next.config.js's
 * site-wide headers on the answers OpenNext leaves them off (redirects, the
 * proxy's own answers). On the PostHog rewrite and on a container's answers
 * (an image built without the Worker's settings) they replace what is there.
 */
function visitorResponse(
  response: Response,
  url: URL,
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
  for (const [name, value] of Object.entries(
    siteHeaders as Record<string, string>,
  ))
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
function notModified(request: Request, response: Response): Response {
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

const asVercelRequest = (request: Request): Request =>
  new Request(request, {
    headers: platformHeaders(
      request.headers,
      (request as Request & { cf?: CloudflareGeo }).cf,
      new URL(request.url),
    ),
  });

/** The firewall rules Vercel ran in front of the app; null lets it through. */
async function firewall(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  const decision = edgeDecision(
    pathname,
    request.headers.get("user-agent"),
    Boolean(
      (request as Request & { cf?: { verifiedBotCategory?: unknown } }).cf
        ?.verifiedBotCategory,
    ),
  );
  if (decision?.action === "deny")
    return new Response("Forbidden", {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  if (decision?.action === "missing")
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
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

async function respond(
  request: Request,
  env: Env,
  ctx: Context,
  url: URL,
): Promise<Response> {
  // On Vercel the www domain redirected to the apex.
  if (url.hostname === `www.${SITE_HOSTNAME}`) {
    url.hostname = SITE_HOSTNAME;
    return new Response(null, {
      status: 308,
      headers: { Location: url.toString() },
    });
  }
  // The server Worker's own paths (it hands cache entries to this Worker
  // there) are not the visitor's to ask for.
  if (url.pathname.startsWith("/__gitdiagram/"))
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  const refused = await firewall(request, env, url.pathname);
  if (refused) return refused;
  const forwarded = asVercelRequest(request);
  return (
    answeredHere(forwarded, env, url) ??
    withEdgeAnswers(
      request,
      url,
      ctx,
      {
        buildId: build.buildId,
        sponsorPreviewCampaign: env.SPONSOR_PREVIEW_CAMPAIGN,
        kv: env.PAGE_CACHE_KV,
      },
      () => handler.fetch(forwarded, env, ctx),
    )
  );
}

/**
 * The ffmpeg and Chromium routes, which run in the render containers. The
 * Worker answers what it can itself, so a stray request never wakes one.
 */
async function container(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const refusal = containerRefusal(
    request.method,
    url.pathname,
    request.headers.get("origin"),
    url,
  );
  if (refusal)
    return refusal.error
      ? Response.json(
          { ok: false, error: refusal.error },
          { status: refusal.status, headers: { "Cache-Control": "no-store" } },
        )
      : new Response(null, { status: refusal.status });
  // Laying a diagram out and writing the browse index are asked for by the
  // site itself, with CRON_SECRET: a stranger never wakes a container for it.
  if (
    isInternalContainerPath(url.pathname) &&
    (!env.CRON_SECRET ||
      request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`)
  )
    return Response.json(
      { ok: false, error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  const limited = await firewall(request, env, url.pathname);
  if (limited) return limited;
  const forwarded = asVercelRequest(request);
  // Segments spread over the render pool and fail over between instances
  // themselves; see workers/render.
  if (url.pathname.replace(/\/+$/, "").endsWith("/segment"))
    return forwardToRender(forwarded, env);
  // A deploy replaces the container instances. For a few seconds the one a
  // request is sent to may be gone, which throws here rather than answering;
  // the next try reaches its replacement. The bodies are a few hundred bytes.
  // A GET (the browse index drain) has no body, and a Request can't carry one.
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await forwarded.arrayBuffer() : null;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await forwardToRender(
        body ? new Request(forwarded, { body }) : new Request(forwarded),
        env,
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "container.unreachable",
          path: url.pathname,
          attempt,
          error: error instanceof Error ? error.message.slice(0, 200) : "?",
        }),
      );
      if (request.signal.aborted || attempt === 4)
        return Response.json(
          {
            ok: false,
            error: "Videos are unavailable for a moment. Try again shortly.",
          },
          {
            status: 503,
            headers: { "Cache-Control": "no-store", "Retry-After": "5" },
          },
        );
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

let isolateHasServed = false;

const worker = {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === BROWSE_SEARCH_PATH) return browseSearch(request, env);
    // The branch preview reads live storage: making a diagram or a video
    // there would write live data (the browse index, artifacts) with code
    // that isn't live yet (scripts/cf-preview.mjs).
    if (
      env.PREVIEW_READ_ONLY === "1" &&
      request.method === "POST" &&
      PREVIEW_BLOCKED_WRITES.test(url.pathname)
    ) {
      console.log(
        JSON.stringify({ event: "preview.write_refused", path: url.pathname }),
      );
      return Response.json(
        {
          error:
            "This preview only shows diagrams and videos: it can't make them.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (isContainerPath(url.pathname))
      return visitorResponse(await container(request, env, url), url, true);
    const startedAt = Date.now();
    const firstInIsolate = !isolateHasServed;
    isolateHasServed = true;
    const answer = notModified(
      request,
      visitorResponse(await respond(request, env, ctx, url), url),
    );
    // For anyone measuring from outside: the time until this Worker had its
    // answer's headers (I/O only; a Worker's clock stands still while it
    // computes), whether the request started a new isolate, and what the
    // page cache had to fetch.
    answer.headers.append(
      "server-timing",
      [
        `edge;dur=${Date.now() - startedAt};desc="${firstInIsolate ? "new isolate" : "warm"}"`,
        // `origin`: this location had no copy of the page and asked the
        // server Worker for the entry.
        ...cacheTimings(ctx),
      ].join(", "),
    );
    return answer;
  },

  // Cloudflare cron triggers stand in for Vercel's crons: the same routes,
  // called the same way (GET with `Authorization: Bearer CRON_SECRET`).
  async scheduled(
    controller: { cron: string; scheduledTime: number },
    env: Env,
    ctx: Context,
  ): Promise<void> {
    const path = CRON_ROUTES[controller.cron];
    if (!path) {
      console.error(
        JSON.stringify({ event: "cron.unknown", cron: controller.cron }),
      );
      return;
    }
    const origin = env.SITE_ORIGIN ?? "https://gitdiagram.com";
    // Use the scheduled time so a delayed cron doesn't skip a slice.
    const { accelerated, indexPaths } = warmSchedule(
      controller.cron,
      env.SITE_ORIGIN,
      env.WARM_UNTIL,
      controller.scheduledTime,
    );
    const rolling = indexPaths.length > 0;
    const latest = accelerated && rolling && path === "/api/internal/warm";
    const run = (async (): Promise<WarmRepo[]> => {
      const startedAt = Date.now();
      try {
        const response = await env.WORKER_SELF_REFERENCE.fetch(
          new Request(`${origin}${path}${latest ? "?latest=1" : ""}`, {
            headers: {
              authorization: `Bearer ${env.CRON_SECRET ?? ""}`,
              "user-agent": "cloudflare-cron/1.0",
            },
          }),
        );
        let body = await response.text();
        let names: WarmRepo[] = [];
        if (
          latest &&
          response.headers.get("content-type")?.includes("application/json")
        ) {
          const { recent, ...summary } = JSON.parse(body) as {
            recent?: WarmRepo[];
          };
          if (Array.isArray(recent)) names = recent;
          body = JSON.stringify(summary);
        }
        console.log(
          JSON.stringify({
            event: "cron.finished",
            cron: controller.cron,
            path,
            status: response.status,
            elapsed_ms: Date.now() - startedAt,
            body: body.slice(0, 300),
          }),
        );
        return names;
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "cron.failed",
            cron: controller.cron,
            path,
            error: error instanceof Error ? error.message : "unknown",
          }),
        );
        return [];
      }
    })();
    ctx.waitUntil(run);
    // The first minutes after a deploy: every page cache is empty for the
    // new build, so the busiest pages are warmed now, not by visitors. The
    // site only: a preview or staging copy renders nothing it is not asked.
    const deployMinute =
      controller.cron === "* * * * *" && origin === `https://${SITE_HOSTNAME}`
        ? deployWarmMinute(env.CF_VERSION_METADATA?.timestamp)
        : null;
    if (rolling || deployMinute !== null) {
      const indexes =
        deployMinute === null ? indexPaths : deployWarmIndexPages(deployMinute);
      ctx.waitUntil(
        warmPages(
          env,
          origin,
          indexes,
          rolling || deployMinute === 0,
          accelerated,
          deployMinute,
          run,
        ).catch((error: unknown) =>
          console.error(
            JSON.stringify({
              event: "pages.warm_failed",
              minute: deployMinute,
              error: error instanceof Error ? error.message : "unknown",
            }),
          ),
        ),
      );
    }
    if (accelerated && rolling) {
      ctx.waitUntil(
        keepContainersAwake(env, origin).catch((error: unknown) =>
          console.error(
            JSON.stringify({
              event: "containers.keep_awake_failed",
              error: error instanceof Error ? error.message : "unknown",
            }),
          ),
        ),
      );
    }
    // Start new images on the regular pool and overflow after deploys.
    if (controller.cron === WARM_CRON) {
      ctx.waitUntil(
        warmContainers(env, origin).then(
          (started) => {
            if (started)
              console.log(
                JSON.stringify({ event: "containers.warmed", started }),
              );
          },
          (error: unknown) =>
            console.error(
              JSON.stringify({
                event: "containers.warm_failed",
                error: error instanceof Error ? error.message : "unknown",
              }),
            ),
        ),
      );
    }
    await run;
  },
};

export default worker;
