// The shared cache for route answers (see "The shared cache" in
// src/lib/cloudflare-edge.ts): what Vercel's CDN did for a route handler that
// answers with `s-maxage` or `CDN-Cache-Control`, plus exact canonical `/browse`
// HTML and App Router RSC navigations (scoped by build id, paid sponsor rotation
// slot, and RSC state-tree variant).
// Kept per Cloudflare location in the Cache API (with Workers KV as global
// second tier for `/browse`); a stale copy is answered at once and refreshed
// after the response.
import {
  EDGE_ANSWERS_CACHE,
  browsePageEdgeKey,
  browsePageEdgeVariant,
  edgeAnswerKey,
  hasValidRscCacheBuster,
  isSharedCacheRequest,
  sharedLifetime,
  type BrowseEdgeVariant,
} from "../src/lib/cloudflare-edge";
import {
  extractEarlyHintsLink,
  gzipText,
  responseFromGzip,
  type KvNamespace,
} from "../src/lib/colo-cache";
import {
  isProductionSponsorHost,
  sponsorRotationSlot,
} from "../src/lib/sponsor-campaign";

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

export interface EdgeAnswerOptions {
  /** Current OpenNext build id, so cached HTML/RSC never survives a deploy. */
  buildId: string;
  /** Preview campaign override on non-production hosts (skips browse caching). */
  sponsorPreviewCampaign?: string;
  /** Global second-tier Workers KV namespace for `/browse` pages. */
  kv?: KvNamespace;
  /** Called on a `/browse` cache hit so the edge Worker can record Server-Timing. */
  onTier?: (tier: "colo" | "kv", durationMs: number) => void;
}

const STORED_AT = "x-edge-stored-at";
const FRESH_FOR = "x-edge-fresh-for";
const EXPIRES_AT = "x-edge-expires-at";
const VISITOR_CACHE_CONTROL = "x-edge-cache-control";
const STORED_CONTENT_TYPE = "x-edge-content-type";
const STORED_ENCODING = "x-edge-encoding";
/** Says how an answer was served: HIT, STALE (refreshing) or MISS (kept now). */
export const EDGE_CACHE_HEADER = "x-edge-cache";

const BROWSE_KV_CACHE_TTL_SECONDS = 60;
const BROWSE_KV_MIN_TTL_SECONDS = 60;

interface BrowseKvMeta {
  v: 1;
  enc: "gzip";
  ct: string;
  cc: string;
  sa: number;
  ff: number;
  ea: number;
  vary?: string;
  lk?: string;
}

function browseKvKey(cacheKey: string): string {
  // cacheKey is `http://edge-answers.local/<host>/<buildId>/<slot>[/<variant>]/browse[?<params>]`
  return `b:${cacheKey.replace(/^http:\/\/edge-answers\.local\//, "")}`;
}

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

function expectedBrowseContentType(
  variant: BrowseEdgeVariant,
  contentType: string,
): boolean {
  const lower = contentType.toLowerCase();
  return variant === "html"
    ? lower.startsWith("text/html")
    : lower.startsWith("text/x-component");
}

function isValidBrowseBody(variant: BrowseEdgeVariant, body: string): boolean {
  if (!body || body.includes("Browse index unavailable")) return false;
  if (variant === "html") return body.includes("data-browse-tray");
  if (variant.startsWith("rsc:")) {
    // Full RSC navigation must include serialized initialResult items so we
    // never cache a failed/empty browse index payload.
    return body.includes('"initialResult":{"items":[');
  }
  // Prefetch / segment prefetch returns a Flight route tree without items.
  return true;
}

async function keepBrowsePage(
  key: string,
  variant: BrowseEdgeVariant,
  response: Response,
  slotEndsAt: number,
  kv?: KvNamespace,
): Promise<void> {
  if (response.status !== 200 || response.headers.has("set-cookie")) return;
  const contentType = response.headers.get("content-type") ?? "";
  if (!expectedBrowseContentType(variant, contentType)) return;
  const body = await response.text();
  if (!isValidBrowseBody(variant, body)) return;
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
  const visitorCc =
    variant === "html"
      ? "public, max-age=0, must-revalidate"
      : "private, no-cache, no-store, max-age=0, must-revalidate";
  const earlyHints = variant === "html" ? extractEarlyHintsLink(body) : null;
  const gzipped = await gzipText(body);

  const headers = new Headers(response.headers);
  headers.set(VISITOR_CACHE_CONTROL, visitorCc);
  headers.set(STORED_AT, String(now));
  headers.set(FRESH_FOR, String(fresh));
  headers.set(EXPIRES_AT, String(expiresAt));
  headers.set(STORED_CONTENT_TYPE, contentType);
  headers.set(STORED_ENCODING, "gzip");
  headers.set("content-type", "application/octet-stream");
  headers.set("cache-control", `max-age=${totalSeconds}`);
  if (earlyHints) {
    headers.set("link", earlyHints);
  }
  headers.delete("content-length");
  headers.delete("content-encoding");

  const writes: Promise<unknown>[] = [
    answers().then((cache) =>
      cache.put(
        key,
        new Response(gzipped as BodyInit, { status: 200, headers }),
      ),
    ),
  ];

  if (kv) {
    const vary = response.headers.get("vary") ?? undefined;
    let meta: BrowseKvMeta = {
      v: 1,
      enc: "gzip",
      ct: contentType,
      cc: visitorCc,
      sa: now,
      ff: fresh,
      ea: expiresAt,
      ...(vary ? { vary } : {}),
      ...(earlyHints ? { lk: earlyHints } : {}),
    };
    const encoder = new TextEncoder();
    if (encoder.encode(JSON.stringify(meta)).byteLength > 1024 && meta.lk) {
      meta = { ...meta };
      delete meta.lk;
    }
    if (encoder.encode(JSON.stringify(meta)).byteLength <= 1024) {
      writes.push(
        kv
          .put(browseKvKey(key), gzipped, {
            expirationTtl: Math.max(BROWSE_KV_MIN_TTL_SECONDS, totalSeconds),
            metadata: meta,
          })
          .catch((error: unknown) =>
            console.error(
              JSON.stringify({
                event: "edge.browse_kv_write_failed",
                variant,
                error: error instanceof Error ? error.message : "unknown",
              }),
            ),
          ),
      );
    }
  }

  await Promise.all(writes);
}

function answerFromHeld(
  request: Request,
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
  const storedContentType = headers.get(STORED_CONTENT_TYPE);
  const isGzipped = headers.get(STORED_ENCODING) === "gzip";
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
  if (storedContentType) headers.set("content-type", storedContentType);
  for (const name of [
    STORED_AT,
    FRESH_FOR,
    EXPIRES_AT,
    VISITOR_CACHE_CONTROL,
    STORED_CONTENT_TYPE,
    STORED_ENCODING,
    "cache-tag",
  ])
    headers.delete(name);
  headers.set("age", String(age));
  headers.set(EDGE_CACHE_HEADER, stale ? "STALE" : "HIT");
  if (isGzipped && held.body) {
    return responseFromGzip(request, held.body, headers);
  }
  return new Response(held.body, { status: 200, headers });
}

async function matchBrowseKv(
  request: Request,
  key: string,
  variant: BrowseEdgeVariant,
  ctx: Context,
  options: EdgeAnswerOptions,
  onStale: () => Promise<unknown>,
): Promise<Response | null> {
  const kv = options.kv;
  if (!kv) return null;
  const kvStart = Date.now();
  let result: { value: ArrayBuffer | null; metadata: BrowseKvMeta | null };
  try {
    result = await kv.getWithMetadata<BrowseKvMeta>(browseKvKey(key), {
      type: "arrayBuffer",
      cacheTtl: BROWSE_KV_CACHE_TTL_SECONDS,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "edge.browse_kv_read_failed",
        variant,
        error: error instanceof Error ? error.message : "unknown",
      }),
    );
    return null;
  }
  const { value: gzipped, metadata: meta } = result;
  const now = Date.now();
  if (
    !gzipped ||
    !meta ||
    meta.v !== 1 ||
    meta.enc !== "gzip" ||
    !Number.isFinite(meta.ea) ||
    now >= meta.ea
  ) {
    return null;
  }
  const remainingSeconds = Math.floor((meta.ea - now) / 1000);
  if (remainingSeconds > 0) {
    const cacheHeaders = new Headers({
      "content-type": "application/octet-stream",
      [STORED_CONTENT_TYPE]: meta.ct,
      [STORED_ENCODING]: "gzip",
      [VISITOR_CACHE_CONTROL]: meta.cc,
      [STORED_AT]: String(meta.sa),
      [FRESH_FOR]: String(meta.ff),
      [EXPIRES_AT]: String(meta.ea),
      "cache-control": `max-age=${remainingSeconds}`,
    });
    if (meta.vary) cacheHeaders.set("vary", meta.vary);
    if (meta.lk) cacheHeaders.set("link", meta.lk);
    ctx.waitUntil(
      answers()
        .then((cache) =>
          cache.put(
            key,
            new Response(gzipped, { status: 200, headers: cacheHeaders }),
          ),
        )
        .catch(() => undefined),
    );
  }
  const age = Math.max(0, Math.floor((now - meta.sa) / 1000));
  const stale = !(age <= meta.ff);
  if (stale && !refreshing.has(key)) {
    refreshing.add(key);
    ctx.waitUntil(
      onStale()
        .catch(() => undefined)
        .finally(() => refreshing.delete(key)),
    );
  }
  options.onTier?.("kv", Date.now() - kvStart);
  const headers = new Headers({
    "content-type": meta.ct,
    "cache-control": meta.cc,
    age: String(age),
    [EDGE_CACHE_HEADER]: stale ? "STALE" : "HIT",
  });
  if (meta.vary) headers.set("vary", meta.vary);
  if (meta.lk) headers.set("link", meta.lk);
  return responseFromGzip(request, gzipped, headers);
}

async function browseVariantFor(
  request: Request,
  url: URL,
  options: EdgeAnswerOptions,
): Promise<BrowseEdgeVariant | null> {
  if (
    options.sponsorPreviewCampaign &&
    !isProductionSponsorHost(url.hostname)
  ) {
    return null;
  }
  const variant = browsePageEdgeVariant(request.method, url, request.headers);
  // An RSC request whose `_rsc` Next.js would not accept is the server's to
  // answer (with its redirect to the right one), never a kept copy.
  if (
    variant !== null &&
    variant !== "html" &&
    !(await hasValidRscCacheBuster(url, request.headers))
  )
    return null;
  return variant;
}

/**
 * Checks this location's Cache API (and Workers KV for `/browse`) directly
 * (used by the tiny `gitdiagram-edge` Worker to answer cached API and `/browse`
 * hits without waking `gitdiagram`). Returns null on a miss so the caller can
 * forward to the server or site Worker.
 */
export async function matchEdgeAnswer(
  request: Request,
  url: URL,
  ctx: Context,
  options: EdgeAnswerOptions,
  refresh: () => Promise<Response>,
): Promise<Response | null> {
  const browseVariant = await browseVariantFor(request, url, options);
  if (
    !browseVariant &&
    !isSharedCacheRequest(request.method, url.pathname, request.headers)
  ) {
    return null;
  }
  const key = browseVariant
    ? browsePageEdgeKey(url, {
        buildId: options.buildId,
        variant: browseVariant,
      })
    : edgeAnswerKey(url);
  const onStale = async () => {
    const response = await refresh();
    await response.body?.cancel();
  };
  let held: Response | undefined;
  try {
    held = await (await answers()).match(key);
  } catch {
    held = undefined;
  }
  if (held) {
    const answered = answerFromHeld(request, key, held, ctx, onStale);
    if (answered) {
      if (browseVariant) options.onTier?.("colo", 0);
      return answered;
    }
  }
  if (browseVariant) {
    return matchBrowseKv(request, key, browseVariant, ctx, options, onStale);
  }
  return null;
}

/**
 * Answers a cacheable API read or `/browse` HTML/RSC page from this location's
 * copy (or Workers KV for `/browse`) when there is one, else from `app`,
 * keeping the answer when it qualifies.
 */
export async function withEdgeAnswers(
  request: Request,
  url: URL,
  ctx: Context,
  options: EdgeAnswerOptions,
  app: () => Promise<Response>,
): Promise<Response> {
  const browseVariant = await browseVariantFor(request, url, options);
  if (
    !browseVariant &&
    !isSharedCacheRequest(request.method, url.pathname, request.headers)
  )
    return app();
  const startedAt = Date.now();
  const slot = browseVariant ? sponsorRotationSlot(startedAt) : null;
  const key =
    browseVariant && slot
      ? browsePageEdgeKey(url, {
          buildId: options.buildId,
          sponsorSlot: slot.key,
          variant: browseVariant,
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
    if (browseVariant && slot) {
      if (
        response.status !== 200 ||
        response.headers.has("set-cookie") ||
        !expectedBrowseContentType(
          browseVariant,
          response.headers.get("content-type") ?? "",
        )
      ) {
        return response;
      }
      // If the render crossed a sponsor slot boundary, skip caching this copy
      // rather than risking storing HTML/RSC rendered in the previous slot
      // under the new slot's key (or vice versa).
      if (sponsorRotationSlot(Date.now()).key !== slot.key) {
        return response;
      }
      const [visitor, copy] = response.body
        ? response.body.tee()
        : [null, null];
      if (copy) {
        ctx.waitUntil(
          keepBrowsePage(
            key,
            browseVariant,
            new Response(copy, response),
            slot.endsAt,
            options.kv,
          ).catch(() => undefined),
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
  if (held) {
    const answered = answerFromHeld(request, key, held, ctx, () =>
      fetchAndKeep().then((response) => response.body?.cancel()),
    );
    if (answered) {
      if (browseVariant) options.onTier?.("colo", 0);
      return answered;
    }
  }
  if (browseVariant) {
    const fromKv = await matchBrowseKv(
      request,
      key,
      browseVariant,
      ctx,
      options,
      () => fetchAndKeep().then((response) => response.body?.cancel()),
    );
    if (fromKv) return fromKv;
  }
  return fetchAndKeep();
}
