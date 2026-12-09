// The shared cache for route answers (see "The shared cache" in
// src/lib/cloudflare-edge.ts): what Vercel's CDN did for a route handler that
// answers with `s-maxage` or `CDN-Cache-Control`, plus exact canonical plain
// HTML `/browse` pages (scoped by build id and paid sponsor rotation slot).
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
import { extractEarlyHintsLink } from "../src/lib/colo-cache";
import {
  isProductionSponsorHost,
  sponsorRotationSlot,
} from "../src/lib/sponsor-campaign";

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

export interface EdgeAnswerOptions {
  /** Current OpenNext build id, so cached HTML never survives a deploy. */
  buildId: string;
  /** Preview campaign override on non-production hosts (skips HTML caching). */
  sponsorPreviewCampaign?: string;
}

const STORED_AT = "x-edge-stored-at";
const FRESH_FOR = "x-edge-fresh-for";
const EXPIRES_AT = "x-edge-expires-at";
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

// Plain `/browse` HTML pages stay fresh for two minutes at the edge and serve
// stale for at most three more minutes (5 minutes total, matching the browse
// index freshness bound so owner-deleted repos never linger longer), always
// capped to the end of the current paid sponsor rotation slot.
const BROWSE_PAGE_FRESH_SECONDS = 120;
const BROWSE_PAGE_STALE_SECONDS = 180;

async function keep(key: string, response: Response): Promise<void> {
  // Never store an already-stale response from an upstream cache tier as fresh.
  if (response.headers.get(EDGE_CACHE_HEADER) === "STALE") return;
  const lifetime = sharedLifetime(response.status, response.headers);
  if (!lifetime) return;
  if (response.headers.has("vercel-cache-tag")) {
    lifetime.fresh = Math.min(lifetime.fresh, TAGGED_FRESH_SECONDS);
    lifetime.stale = Math.min(lifetime.stale, TAGGED_STALE_SECONDS);
  }
  // If an upstream tier (placed server Cache API) already aged this copy,
  // subtract that age so total freshness across both tiers stays bounded.
  const upstreamAge = Math.max(
    0,
    Number(response.headers.get("age") ?? 0) || 0,
  );
  const fresh = Math.max(0, lifetime.fresh - upstreamAge);
  if (fresh === 0 && lifetime.stale === 0) return;
  const headers = new Headers(response.headers);
  headers.delete(EDGE_CACHE_HEADER);
  headers.delete("age");
  headers.set(VISITOR_CACHE_CONTROL, headers.get("cache-control") ?? "");
  headers.set(STORED_AT, String(Date.now()));
  headers.set(FRESH_FOR, String(fresh));
  // The Cache API's own lifetime for the copy: fresh, then stale.
  headers.set("cache-control", `max-age=${fresh + lifetime.stale}`);
  const cache = await answers();
  await cache.put(key, new Response(response.body, { status: 200, headers }));
}

async function keepBrowsePage(
  key: string,
  response: Response,
  slotEndsAt: number,
): Promise<void> {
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
  const now = Date.now();
  const remainingSeconds = Math.floor((slotEndsAt - now) / 1000);
  if (remainingSeconds <= 1) return;
  const fresh = Math.min(BROWSE_PAGE_FRESH_SECONDS, remainingSeconds);
  const stale = Math.min(
    BROWSE_PAGE_STALE_SECONDS,
    Math.max(0, remainingSeconds - fresh),
  );
  const totalSeconds = fresh + stale;
  const expiresAt = Math.min(now + totalSeconds * 1000, slotEndsAt);
  const headers = new Headers(response.headers);
  headers.set(VISITOR_CACHE_CONTROL, "public, max-age=0, must-revalidate");
  headers.set(STORED_AT, String(now));
  headers.set(FRESH_FOR, String(fresh));
  headers.set(EXPIRES_AT, String(expiresAt));
  headers.set("cache-control", `max-age=${totalSeconds}`);
  const earlyHints = extractEarlyHintsLink(html);
  if (earlyHints) {
    headers.set("link", earlyHints);
  }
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
): Response | null {
  const headers = new Headers(held.headers);
  const now = Date.now();
  const expiresAtHeader = headers.get(EXPIRES_AT);
  if (expiresAtHeader !== null) {
    const expiresAt = Number(expiresAtHeader);
    if (!Number.isFinite(expiresAt) || now >= expiresAt) {
      void held.body?.cancel();
      return null;
    }
  }
  const storedAt = Number(headers.get(STORED_AT));
  const freshFor = Number(headers.get(FRESH_FOR));
  const age = Math.max(0, Math.floor((now - storedAt) / 1000));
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
  for (const name of [
    STORED_AT,
    FRESH_FOR,
    EXPIRES_AT,
    VISITOR_CACHE_CONTROL,
    "cache-tag",
  ])
    headers.delete(name);
  headers.set("age", String(age));
  headers.set(EDGE_CACHE_HEADER, stale ? "STALE" : "HIT");
  return new Response(held.body, { status: 200, headers });
}

function canCacheBrowseHtml(
  request: Request,
  url: URL,
  options: EdgeAnswerOptions,
): boolean {
  if (
    options.sponsorPreviewCampaign &&
    !isProductionSponsorHost(url.hostname)
  ) {
    return false;
  }
  return isEdgeCachedBrowsePage(request.method, url, request.headers);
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
  options: EdgeAnswerOptions,
  refresh: () => Promise<Response>,
): Promise<Response | null> {
  const browsePage = canCacheBrowseHtml(request, url, options);
  if (
    !browsePage &&
    !isSharedCacheRequest(request.method, url.pathname, request.headers)
  ) {
    return null;
  }
  const key = browsePage
    ? browsePageEdgeKey(url, { buildId: options.buildId })
    : edgeAnswerKey(url);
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
  options: EdgeAnswerOptions,
  app: () => Promise<Response>,
): Promise<Response> {
  const browsePage = canCacheBrowseHtml(request, url, options);
  if (
    !browsePage &&
    !isSharedCacheRequest(request.method, url.pathname, request.headers)
  )
    return app();
  const startedAt = Date.now();
  const slot = browsePage ? sponsorRotationSlot(startedAt) : null;
  const key =
    browsePage && slot
      ? browsePageEdgeKey(url, {
          buildId: options.buildId,
          sponsorSlot: slot.key,
        })
      : edgeAnswerKey(url);
  let held: Response | undefined;
  try {
    held = await (await answers()).match(key);
  } catch {
    held = undefined;
  }
  const fetchAndKeep = async (): Promise<Response> => {
    const response = await app();
    if (browsePage && slot) {
      if (
        response.status !== 200 ||
        response.headers.has("set-cookie") ||
        !(response.headers.get("content-type") ?? "")
          .toLowerCase()
          .startsWith("text/html")
      ) {
        return response;
      }
      // If the render crossed a sponsor slot boundary, skip caching this copy
      // rather than risking storing HTML rendered in the previous slot under
      // the new slot's key (or vice versa).
      if (sponsorRotationSlot(Date.now()).key !== slot.key) {
        return response;
      }
      const [visitor, copy] = response.body
        ? response.body.tee()
        : [null, null];
      if (copy) {
        ctx.waitUntil(
          keepBrowsePage(key, new Response(copy, response), slot.endsAt).catch(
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

  const answered = answerFromHeld(key, held, ctx, () =>
    fetchAndKeep().then((response) => response.body?.cancel()),
  );
  return answered ?? fetchAndKeep();
}
