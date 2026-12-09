// The shared cache for route answers (see "The shared cache" in
// src/lib/cloudflare-edge.ts): what Vercel's CDN did for a route handler that
// answers with `s-maxage` or `CDN-Cache-Control`, plus plain HTML `/browse`
// pages (which read `searchParams` and therefore bypass Next's static cache).
// Kept per Cloudflare location in the Cache API; a stale copy is answered at
// once and refreshed after the response.
import {
  EDGE_ANSWERS_CACHE,
  browsePageEdgeKey,
  edgeAnswerKey,
  isEdgeCachedBrowsePage,
  isSharedCacheRequest,
  sharedLifetime,
} from "../src/lib/cloudflare-edge";

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const STORED_AT = "x-edge-stored-at";
const FRESH_FOR = "x-edge-fresh-for";
const VISITOR_CACHE_CONTROL = "x-edge-cache-control";
/** Says how an answer was served: HIT, STALE (refreshing) or MISS (kept now). */
export const EDGE_CACHE_HEADER = "x-edge-cache";

let opened: Promise<Cache> | undefined;
const answers = () => (opened ??= caches.open(EDGE_ANSWERS_CACHE));

// Refreshes under way in this isolate, so a burst of stale hits starts one.
const refreshing = new Set<string>();

// An answer with a cache tag names something that can be replaced (a
// regenerated video). No location hears of the change, so every location
// lets go of tagged answers soon.
const TAGGED_FRESH_SECONDS = 60;
const TAGGED_STALE_SECONDS = 600;

// Plain `/browse` HTML pages stay fresh for two minutes at the edge (matching
// the 5-minute index refresh cadence while staying snappy) and serve stale for
// an hour while refreshing in the background.
const BROWSE_PAGE_FRESH_SECONDS = 120;
const BROWSE_PAGE_STALE_SECONDS = 3600;

async function keep(key: string, response: Response): Promise<void> {
  const lifetime = sharedLifetime(response.status, response.headers);
  if (!lifetime) return;
  if (response.headers.has("vercel-cache-tag")) {
    lifetime.fresh = Math.min(lifetime.fresh, TAGGED_FRESH_SECONDS);
    lifetime.stale = Math.min(lifetime.stale, TAGGED_STALE_SECONDS);
  }
  const headers = new Headers(response.headers);
  headers.set(VISITOR_CACHE_CONTROL, headers.get("cache-control") ?? "");
  headers.set(STORED_AT, String(Date.now()));
  headers.set(FRESH_FOR, String(lifetime.fresh));
  // The Cache API's own lifetime for the copy: fresh, then stale.
  headers.set("cache-control", `max-age=${lifetime.fresh + lifetime.stale}`);
  const cache = await answers();
  await cache.put(key, new Response(response.body, { status: 200, headers }));
}

async function keepBrowsePage(key: string, response: Response): Promise<void> {
  if (response.status !== 200 || response.headers.has("set-cookie")) return;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("text/html")) return;
  const html = await response.text();
  // Never keep a failure fallback or an incomplete stream without listings.
  if (
    !html.includes("data-browse-tray") ||
    html.includes("Browse index unavailable")
  ) {
    return;
  }
  const headers = new Headers(response.headers);
  headers.set(VISITOR_CACHE_CONTROL, "public, max-age=0, must-revalidate");
  headers.set(STORED_AT, String(Date.now()));
  headers.set(FRESH_FOR, String(BROWSE_PAGE_FRESH_SECONDS));
  headers.set(
    "cache-control",
    `max-age=${BROWSE_PAGE_FRESH_SECONDS + BROWSE_PAGE_STALE_SECONDS}`,
  );
  headers.delete("content-length");
  headers.delete("content-encoding");
  const cache = await answers();
  await cache.put(key, new Response(html, { status: 200, headers }));
}

function answerFromHeld(
  key: string,
  held: Response,
  ctx: Context,
  onStale: () => Promise<unknown>,
): Response {
  const headers = new Headers(held.headers);
  const storedAt = Number(headers.get(STORED_AT));
  const freshFor = Number(headers.get(FRESH_FOR));
  const age = Math.max(0, Math.floor((Date.now() - storedAt) / 1000));
  const stale = !(age <= freshFor);
  if (stale && !refreshing.has(key)) {
    refreshing.add(key);
    ctx.waitUntil(
      onStale()
        .catch(() => undefined)
        .finally(() => refreshing.delete(key)),
    );
  }
  headers.set("cache-control", headers.get(VISITOR_CACHE_CONTROL) ?? "");
  for (const name of [STORED_AT, FRESH_FOR, VISITOR_CACHE_CONTROL, "cache-tag"])
    headers.delete(name);
  headers.set("age", String(age));
  headers.set(EDGE_CACHE_HEADER, stale ? "STALE" : "HIT");
  return new Response(held.body, { status: 200, headers });
}

/**
 * Checks this location's Cache API directly (used by the tiny `gitdiagram-edge`
 * Worker to answer cached API and `/browse` hits without waking `gitdiagram`).
 * Returns null on a miss so the caller can forward to the site Worker.
 */
export async function matchEdgeAnswer(
  request: Request,
  url: URL,
  ctx: Context,
  refresh: () => Promise<Response>,
): Promise<Response | null> {
  const browsePage = isEdgeCachedBrowsePage(
    request.method,
    url,
    request.headers,
  );
  if (
    !browsePage &&
    !isSharedCacheRequest(request.method, url.pathname, request.headers)
  ) {
    return null;
  }
  const key = browsePage ? browsePageEdgeKey(url) : edgeAnswerKey(url);
  let held: Response | undefined;
  try {
    held = await (await answers()).match(key);
  } catch {
    held = undefined;
  }
  if (!held) return null;
  return answerFromHeld(key, held, ctx, async () => {
    const response = await refresh();
    await response.body?.cancel();
  });
}

/**
 * Answers a cacheable API read or plain `/browse` HTML page from this
 * location's copy when there is one, else from `app`, keeping the answer when
 * it qualifies.
 */
export async function withEdgeAnswers(
  request: Request,
  url: URL,
  ctx: Context,
  app: () => Promise<Response>,
): Promise<Response> {
  const browsePage = isEdgeCachedBrowsePage(
    request.method,
    url,
    request.headers,
  );
  if (
    !browsePage &&
    !isSharedCacheRequest(request.method, url.pathname, request.headers)
  )
    return app();
  const key = browsePage ? browsePageEdgeKey(url) : edgeAnswerKey(url);
  let held: Response | undefined;
  try {
    held = await (await answers()).match(key);
  } catch {
    held = undefined;
  }
  const fetchAndKeep = async (): Promise<Response> => {
    const response = await app();
    if (browsePage) {
      if (
        response.status !== 200 ||
        response.headers.has("set-cookie") ||
        !(response.headers.get("content-type") ?? "")
          .toLowerCase()
          .startsWith("text/html")
      ) {
        return response;
      }
      const [visitor, copy] = response.body
        ? response.body.tee()
        : [null, null];
      if (copy) {
        ctx.waitUntil(
          keepBrowsePage(key, new Response(copy, response)).catch(
            () => undefined,
          ),
        );
      }
      const answer = new Response(visitor, response);
      answer.headers.set(EDGE_CACHE_HEADER, "MISS");
      return answer;
    }
    if (!sharedLifetime(response.status, response.headers)) return response;
    const [visitor, copy] = response.body ? response.body.tee() : [null, null];
    ctx.waitUntil(
      keep(key, new Response(copy, response)).catch(() => undefined),
    );
    const answer = new Response(visitor, response);
    answer.headers.set(EDGE_CACHE_HEADER, "MISS");
    return answer;
  };
  if (!held) return fetchAndKeep();

  return answerFromHeld(key, held, ctx, () =>
    fetchAndKeep().then((response) => response.body?.cancel()),
  );
}
