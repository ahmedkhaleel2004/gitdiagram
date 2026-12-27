// Core fetch handler for `gitdiagram-edge` (cloudflare/edge.ts). Separated from
// the build-time JSON imports (`.open-next/build.json`, `site-headers.json`) so
// unit tests can exercise the full edge Worker directly without a Cloudflare
// build.
import {
  analyticsContext,
  anonymousCredentialStatusAnswer,
  edgeMayGoDirectToServer,
  isEdgeCachedBrowsePage,
  isSharedCacheRequest,
  platformHeaders,
  posthogProxyHeaders,
  posthogProxyUrl,
  runsWhereTheVisitorIs,
  WARM_SECRET_HEADER,
  type CloudflareGeo,
} from "../src/lib/cloudflare-edge";
import {
  ENTRY_ENCODING,
  ENTRY_WANTED,
  UNROUTED,
  answerFromCopy,
  answerFromEntry,
  edgePageRequest,
  warmCopyFromServer,
  type KvNamespace,
  type RouteCacheManifest,
} from "../src/lib/colo-cache";
import {
  recordedMcpAnswer,
  type RecordedMcpAnswers,
} from "../src/lib/mcp-edge";
import { entersProxy, proxyDecision } from "../src/lib/proxy-rules";
import {
  SPONSOR_ANSWER_HEADERS,
  sponsorAnswer,
} from "../src/lib/sponsor-campaign";
import {
  STATIC_FILES_PATH,
  staticFileKey,
  type StaticFileMetadata,
} from "../src/lib/static-files";
import { withEdgeAnswers } from "./edge-answers";
import {
  SITE_HOSTNAME,
  countAgentFetch,
  firewall,
  firewallDecision,
  notFound,
  notModified,
  visitorResponse,
  type Fetcher,
  type VisitorEnv,
} from "./visitor";

export interface EdgeBuildInfo {
  buildId: string;
  routeCache?: RouteCacheManifest | null;
}

export interface EdgeWorkerEnv extends VisitorEnv {
  /** The site's Worker (`gitdiagram`): everything this one does not answer. */
  SITE: Fetcher;
  /** The placed server, which a copy of a page is rechecked against. */
  SERVER?: Fetcher;
  /** Global second-tier page cache in Workers KV (pre-compressed). */
  PAGE_CACHE_KV?: KvNamespace;
  /** See cloudflare/worker.ts; here it pins the rechecks. */
  SERVER_VERSION_OVERRIDE?: string;
  SPONSOR_PREVIEW_CAMPAIGN?: string;
  NEXT_INC_CACHE_R2_PREFIX?: string;
  SITE_ORIGIN?: string;
  /** "1" sends every `/mcp` request to the server again, without a deploy. */
  MCP_FROM_SERVER?: string;
}

export interface EdgeWorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** An MCP request goes on when none has from this isolate for this long. */
const MCP_ONWARD_MS = 15_000;

/**
 * The firewall's refusal that needs nothing but the request (a scanner's
 * path): answered here, so the junk a site attracts goes no further. The
 * rate limits are the site's Worker's.
 */
function refusal(request: Request, url: URL): Response | null {
  if (url.hostname === `www.${SITE_HOSTNAME}`) return null;
  return firewallDecision(request, url.pathname)?.action === "missing"
    ? notFound()
    : null;
}

/**
 * A hashed file this version was not deployed with. Workers Assets answers
 * the ones it has before this Worker runs, so this is a newer build's file,
 * asked for while a deploy spreads, or one long gone. The deploy wrote the
 * new build's to KV before anything went live (src/lib/static-files.ts);
 * the site's Worker, with files of its own, is asked after that. A "not
 * found" is never kept: the file may be there a second later.
 */
async function otherBuildFile(
  request: Request,
  env: EdgeWorkerEnv,
  pathname: string,
): Promise<Response> {
  let failure: string | undefined;
  try {
    const kept = await env.PAGE_CACHE_KV?.getWithMetadata<StaticFileMetadata>(
      staticFileKey(pathname),
      { type: "arrayBuffer" },
    );
    if (kept?.value)
      return new Response(request.method === "HEAD" ? null : kept.value, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Type": kept.metadata?.type ?? "application/octet-stream",
        },
      });
  } catch (error) {
    failure = error instanceof Error ? error.message : "unknown";
  }
  const answer = await env.SITE.fetch(
    new Request(request, {
      redirect: "manual",
      cf: (request as Request & { cf?: object }).cf,
    } as RequestInit),
  );
  if (answer.ok && !failure) return answer;
  console.warn(
    JSON.stringify({
      event: "edge.static_file_missing",
      path: pathname,
      status: answer.status,
      ...(failure ? { error: failure } : {}),
    }),
  );
  if (answer.ok || answer.status === 304) return answer;
  const missing = new Response(answer.body, answer);
  missing.headers.set("Cache-Control", "no-store");
  return missing;
}

export function createEdgeHandler(
  build: EdgeBuildInfo,
  siteHeaders: Record<string, string>,
  mcpAnswers: RecordedMcpAnswers | null = null,
) {
  // How long the trip to the server (or KV / PostHog) took, for Server-Timing.
  const serverTrips = new WeakMap<Request, string>();
  // Requests this Worker already counted against the per-address limit.
  const limitCounted = new WeakSet<Request>();
  let isolateHasServed = false;
  let mcpWentOnAt = -Infinity;

  /** The request as it came (`cf`, the visitor's place and network, by name). */
  const asItCame = (request: Request) =>
    new Request(request, {
      redirect: "manual",
      cf: (request as Request & { cf?: object }).cf,
    } as RequestInit);

  /**
   * An MCP request whose answer this build knows (src/lib/mcp-edge.ts); null
   * for every other, tool calls first of all.
   *
   * A handshake goes on to the server as well, after the answer: the server
   * counts it as a session (src/server/mcp/usage.ts). So that a diagram run
   * finds the server near these callers (`gitdiagram-server-local`) as warm as
   * when it answered all of this itself, any other request goes on too when
   * none has for 15 seconds.
   */
  async function mcpAnswer(
    request: Request,
    env: EdgeWorkerEnv,
    ctx: EdgeWorkerContext,
    url: URL,
  ): Promise<Response | null> {
    if (!mcpAnswers || env.MCP_FROM_SERVER === "1") return null;
    const answer = await recordedMcpAnswer(request, url, mcpAnswers);
    if (!answer) return null;
    const now = Date.now();
    if (answer.handshake || now - mcpWentOnAt >= MCP_ONWARD_MS) {
      mcpWentOnAt = now;
      ctx.waitUntil(
        env.SITE.fetch(asItCame(request))
          .then(async (response) => {
            await response.arrayBuffer();
            if (response.status >= 500)
              throw new Error(`answered ${response.status}`);
          })
          .catch((error: unknown) =>
            console.error(
              JSON.stringify({
                event: "edge.mcp_onward_failed",
                handshake: answer.handshake,
                error: error instanceof Error ? error.message : "unknown",
              }),
            ),
          ),
      );
    } else if (entersProxy(url.pathname, request.headers)) {
      // The site's Worker counts a known crawler's or agent's fetch when it
      // gets the request; this one it does not get.
      countAgentFetch(env, ctx, request.headers.get("user-agent"), "mcp");
    }
    return answer.response;
  }

  /**
   * This Worker's own answer to a request, or null when the site's Worker
   * answers it.
   */
  async function ownAnswer(
    request: Request,
    env: EdgeWorkerEnv,
    ctx: EdgeWorkerContext,
    url: URL,
  ): Promise<Response | null> {
    if (url.hostname === `www.${SITE_HOSTNAME}`) return null;
    const cf = (request as Request & { cf?: CloudflareGeo }).cf;
    // First-party PostHog reverse proxy (`/phx9a/*`): handled directly at the
    // edge so analytics events, flags, and session replay never wake the
    // heavier `gitdiagram` site Worker.
    const posthogTarget = posthogProxyUrl(url);
    if (posthogTarget) {
      const headers = posthogProxyHeaders(request.headers, cf, url);
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const askedAt = Date.now();
      try {
        const response = await fetch(posthogTarget.toString(), {
          method: request.method,
          headers,
          body: hasBody ? request.body : undefined,
          redirect: "manual",
        });
        serverTrips.set(request, `posthog;dur=${Date.now() - askedAt}`);
        // PostHog never sets a cookie on our site.
        const answer = new Response(response.body, response);
        answer.headers.delete("set-cookie");
        return answer;
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "edge.posthog_proxy_failed",
            path: url.pathname,
            method: request.method,
            error: error instanceof Error ? error.message : "unknown",
          }),
        );
        if (!hasBody) return null;
        return new Response("Bad Gateway", {
          status: 502,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }
    if (request.method === "POST") {
      return (
        (await mcpAnswer(request, env, ctx, url)) ??
        anonymousCredentialStatusAnswer(request, url)
      );
    }
    if (
      url.pathname.startsWith(STATIC_FILES_PATH) &&
      (request.method === "GET" || request.method === "HEAD")
    )
      return otherBuildFile(request, env, url.pathname);
    if (request.method !== "GET") return null;
    const path = url.pathname.replace(/\/+$/, "");
    if (path === "/api/sponsor")
      return Response.json(
        sponsorAnswer(url.hostname, Date.now(), env.SPONSOR_PREVIEW_CAMPAIGN),
        { headers: SPONSOR_ANSWER_HEADERS },
      );
    if (path === "/api/analytics-context")
      return Response.json(
        analyticsContext(platformHeaders(request.headers, cf, url)),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    // The Next.js proxy's rules (src/lib/proxy-rules.ts). What the proxy would
    // answer or rewrite itself (a forged Server Action, a mixed-case address,
    // a Markdown twin) is the site's Worker's; a known crawler on an ordinary
    // page is only counted, here, once this Worker knows it will answer.
    let crawled: string | null = null;
    if (entersProxy(url.pathname, request.headers)) {
      const { decision, surface } = proxyDecision(
        request.method,
        url.pathname,
        request.headers,
      );
      if (decision.action !== "next") return null;
      crawled = surface;
    }
    const counted = () => {
      if (crawled !== null)
        countAgentFetch(env, ctx, request.headers.get("user-agent"), crawled);
    };
    const onTier = (tier: "colo" | "kv", durationMs: number) => {
      if (tier === "kv") serverTrips.set(request, `kv;dur=${durationMs}`);
    };
    // The request as the app saw it on Vercel, marked as the edge Worker's.
    const askServer = (server: Fetcher, entryWanted?: string) => {
      const headers = platformHeaders(request.headers, cf, url);
      headers.set(UNROUTED, "1");
      // Only this Worker says which entry it wants, never a visitor.
      if (entryWanted) headers.set(ENTRY_WANTED, entryWanted);
      else headers.delete(ENTRY_WANTED);
      if (env.SERVER_VERSION_OVERRIDE)
        headers.set(
          "Cloudflare-Workers-Version-Overrides",
          env.SERVER_VERSION_OVERRIDE,
        );
      return server.fetch(
        new Request(request, {
          headers,
          redirect: "manual",
          cf,
        } as RequestInit),
      );
    };
    const askSite = (headers: Headers) =>
      env.SITE.fetch(
        new Request(request.url, {
          headers,
          redirect: "manual",
          cf,
        } as RequestInit),
      );
    // Cached API answers (`/api/browse-index`, `/api/diagram-preview`,
    // `/api/video/catalog`, `/api/video/file`, `/api/video/audio`, `/api/video`)
    // and `/browse` HTML + App Router RSC pages are answered directly here
    // (colo Cache API -> global KV -> warm placed `env.SERVER`) without waking
    // the heavier `gitdiagram` Worker or cold `gitdiagram-server-local`.
    if (
      env.SERVER &&
      firewallDecision(request, url.pathname) === null &&
      !runsWhereTheVisitorIs(request.method, url) &&
      (isSharedCacheRequest(request.method, url.pathname, request.headers) ||
        isEdgeCachedBrowsePage(request.method, url, request.headers))
    ) {
      const directAnswer = await withEdgeAnswers(
        request,
        url,
        ctx,
        {
          buildId: build.buildId,
          sponsorPreviewCampaign: env.SPONSOR_PREVIEW_CAMPAIGN,
          kv: env.PAGE_CACHE_KV,
          onTier,
        },
        async () => {
          const askedAt = Date.now();
          try {
            const response = await askServer(env.SERVER!);
            if (response.status !== 503) {
              serverTrips.set(request, `render;dur=${Date.now() - askedAt}`);
              return response;
            }
            void response.body?.cancel();
          } catch (error) {
            // SITE answers instead (and retries once if the server's
            // isolate died under the request).
            console.error(
              JSON.stringify({
                event: "edge.direct_server_failed",
                path: url.pathname,
                error: error instanceof Error ? error.message : "unknown",
              }),
            );
          }
          return askSite(request.headers);
        },
      );
      counted();
      return directAnswer;
    }
    const target = edgePageRequest(request, url, build.routeCache);
    if (!target) return null;
    const { key } = target;
    // The firewall first (the per-address limit on repository pages): a
    // caller over the limit costs no cache read, from this location or
    // Workers KV, and starts no refresh. Every request is counted, hit or
    // not, as before the global tier.
    const refused = await firewall(request, env, url.pathname);
    if (refused) return refused;
    limitCounted.add(request);
    // A page past its lifetime is answered as it is; the site's Worker gets
    // the request afterwards and queues the re-render, as it always has.
    const held = await answerFromCopy(
      request,
      target,
      env,
      ctx,
      build.buildId,
      {
        restart: async () => {
          // This Worker's own request, not a second visit: the site's Worker
          // counts neither a crawler's fetch nor the per-address limit again.
          const headers = new Headers(request.headers);
          headers.set("user-agent", "gitdiagram-refresh");
          if (env.CRON_SECRET) headers.set(WARM_SECRET_HEADER, env.CRON_SECRET);
          const answer = await askSite(headers);
          await answer.body?.cancel();
        },
        onTier,
      },
    );
    if (held) {
      counted();
      return held;
    }
    // Not here. A page goes straight to the placed server, which answers with
    // its cache entry or renders: one hop, without the site's Worker (whose
    // new isolates are slow) in between. What is not a page, belongs to the
    // unplaced copy of the server, or warms EDGE_ANSWERS_CACHE (edge-cached
    // `/browse`) is handled above or by the site's Worker.
    if (
      !env.SERVER ||
      !edgeMayGoDirectToServer(request.method, url, request.headers)
    )
      return null;
    let answer: Response;
    const askedAt = Date.now();
    try {
      answer = await askServer(env.SERVER, key);
    } catch {
      // The site's Worker asks again (and once more if the server's isolate
      // died under the request).
      return null;
    }
    if (answer.status === 503) {
      void answer.body?.cancel();
      return null;
    }
    counted();
    // Rendered (or redirected, or refused) by the server. When the server
    // rendered a cacheable 200 page, pull its freshly stored cache entry into
    // this location in the background so the very next visit hits locally.
    if (!answer.headers.has(ENTRY_ENCODING)) {
      serverTrips.set(request, `render;dur=${Date.now() - askedAt}`);
      if (
        answer.status === 200 &&
        !answer.headers.has("set-cookie") &&
        (answer.headers.get("content-type")?.startsWith("text/html") ||
          answer.headers.get("content-type")?.startsWith("text/x-component"))
      ) {
        ctx.waitUntil(
          warmCopyFromServer(
            key,
            env,
            build.buildId,
            target.fallbackRevalidate,
          ).catch((error: unknown) =>
            console.error(
              JSON.stringify({
                event: "edge.page_warm_failed",
                path: url.pathname,
                error: error instanceof Error ? error.message : "unknown",
              }),
            ),
          ),
        );
      }
      return answer;
    }
    // The server had the page: it is kept here and answered from.
    const page = await answerFromEntry(key, answer, env, ctx, build.buildId, {
      kind: target.kind,
      segment: target.segment,
      fallbackRevalidate: target.fallbackRevalidate,
    });
    serverTrips.set(request, `origin;dur=${Date.now() - askedAt}`);
    return page;
  }

  return {
    async fetch(
      request: Request,
      env: EdgeWorkerEnv,
      ctx: EdgeWorkerContext,
    ): Promise<Response> {
      const url = new URL(request.url);
      const startedAt = Date.now();
      const firstInIsolate = !isolateHasServed;
      isolateHasServed = true;
      const own =
        refusal(request, url) ?? (await ownAnswer(request, env, ctx, url));
      // Not this Worker's: the request goes on.
      if (!own) {
        const onward = asItCame(request);
        // Counted here already: the site's Worker does not count it again
        // (it honours the warm-up secret on the repository-page limit only).
        if (limitCounted.has(request) && env.CRON_SECRET)
          onward.headers.set(WARM_SECRET_HEADER, env.CRON_SECRET);
        return env.SITE.fetch(onward);
      }
      const answer = notModified(
        request,
        visitorResponse(own, url, siteHeaders),
      );
      // For anyone measuring from outside, as the site's Worker does for its
      // own answers: the time until the answer's headers were ready (I/O only;
      // a Worker's clock stands still while it computes), whether the request
      // started a new isolate, and the trip to the server / KV / PostHog.
      const trip = serverTrips.get(request);
      answer.headers.append(
        "server-timing",
        `edge;dur=${Date.now() - startedAt};desc="${firstInIsolate ? "new isolate" : "warm"}"${trip ? `, ${trip}` : ""}`,
      );
      return answer;
    },
  };
}
