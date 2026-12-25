// The page cache on Cloudflare: a copy of each cached page in every
// Cloudflare location, and the wrappers that go with it
// (open-next.config.ts wires them in). Only the Cloudflare build uses this.
//
// Cached pages live in R2, one bucket for the world, and whether one is
// still valid is a question for the tag cache (Durable Objects). Asked on
// every request, those two round trips are most of a cached page's response
// time, and from another continent each is several hundred milliseconds.
// So the cache has three levels:
//
// 1. Every location keeps its own copy of a page in the Cache API and
//    answers from it alone. A copy is trusted for RECHECK_MS; a hit on an
//    older one is still answered at once, and the copy is brought in line
//    after the response (replaced, or dropped if the page was revalidated).
// 2. A cold location checks Workers KV for a single page containing
//    independently gzipped HTML, RSC and segment data. On a miss it
//    sends the request on to the server Worker
//    marked "entry wanted" (ENTRY_WANTED): if the server has a current entry
//    it answers with that (gzipped) instead of rendering, and the location
//    keeps it and answers from it. One round trip to where the server runs,
//    next to R2 and the tag cache, instead of two long ones from the
//    visitor's side of the world; and a page nobody has cached costs no extra
//    trip, the server just renders it. The server answers from its own
//    location's copies, which hold every page the world has asked for.
// 3. The server reads R2 and asks the tag cache.
//
// Freshness: `revalidatePath` drops the copy where it runs and the copy
// where the server runs at once, so whoever changed a page gets it rendered
// on their next request (not the old page first); a copy in another location
// follows within RECHECK_MS + FRESH_WITHIN_MS plus one request. A copy is only
// ever made of an entry the tag cache calls current, so an invalidated page
// never comes back out of R2 into a location.
//
// OpenNext's own `withRegionalCache` reads R2 on every hit instead (its
// "lazy update") and still asks the tag cache each time.
import type {
  CacheEntryType,
  CacheValue,
  IncrementalCache,
  NextModeTagCache,
  Queue,
  WithLastModified,
} from "@opennextjs/aws/types/overrides.js";

interface ServerBinding {
  fetch(request: Request): Promise<Response>;
}

/**
 * Minimal Cloudflare Workers KV interface (kept free of `@cloudflare/workers-types`
 * so the root Node/Next TypeScript build checks this file cleanly).
 */
export interface KvNamespace {
  getWithMetadata<Metadata = unknown>(
    key: string,
    options: { type: "arrayBuffer"; cacheTtl?: number },
  ): Promise<{ value: ArrayBuffer | null; metadata: Metadata | null }>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: { expirationTtl?: number; metadata?: unknown },
  ): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * What the wrappers need from the Worker runtime: the request in progress
 * (work may continue after its response through `waitUntil`) and the
 * Worker's bindings. OpenNext's `getCloudflareContext()` has this shape.
 */
export type RequestContext = () => {
  ctx: { waitUntil(promise: Promise<unknown>): void };
  env: {
    /** The server Worker, bound in the routing Worker only. */
    SERVER?: ServerBinding;
    /**
     * The server Worker next to the data, bound in both server Workers: the
     * one whose copies every location without its own is answered from.
     */
    PLACED_SERVER?: ServerBinding;
    /** Global second-tier page cache in Workers KV (pre-compressed). */
    PAGE_CACHE_KV?: KvNamespace;
    SERVER_VERSION_OVERRIDE?: string;
    SITE_ORIGIN?: string;
    CRON_SECRET?: string;
  };
};

let requestContext: RequestContext = () => {
  throw new Error("The colo cache has no request context.");
};

/** Set once by open-next.config.ts. */
export function setRequestContext(context: RequestContext): void {
  requestContext = context;
}

/**
 * Where the server Worker hands out cache entries to a location rechecking
 * its copy (cloudflare/server.ts).
 */
export const CACHE_ENTRY_PATH = "/__gitdiagram/cache-entry";
/**
 * On a request the routing Worker forwards: "this location has no copy of
 * this page's entry; answer with the entry if you have a current one". The
 * value is the entry's key.
 */
export const ENTRY_WANTED = "x-gitdiagram-entry-wanted";
/**
 * On a request the edge Worker sends straight to the server Worker: it has
 * not been through OpenNext's routing layer, so the server runs it.
 */
export const UNROUTED = "x-gitdiagram-unrouted";
/**
 * An entry is 60 to 400 KB of JSON and crosses an ocean on its way to the
 * asking location, on a connection that is often new: every doubling of the
 * congestion window is another round trip. The server gzips it (to about a
 * fifth) and says so in this header rather than `Content-Encoding`, which
 * the runtime would act on by itself.
 */
export const ENTRY_ENCODING = "x-gitdiagram-entry-encoding";

/**
 * On the server Worker's 404 for an entry: why it has none. "invalidated":
 * the tag cache says the page changed (a revalidation), so every copy of it
 * goes, Workers KV's too. "missing": nothing could be read (a page nobody
 * has rendered, a failed read, an entry that must not be shared): the
 * asking location drops its own copy and nothing else.
 */
const ENTRY_ABSENT = "x-gitdiagram-entry-absent";

/** Why a location has no current entry to hand out (see ENTRY_ABSENT). */
export interface EntryAbsence {
  absent: "missing" | "invalidated";
}

export function isCurrentEntry(
  lookup: CurrentEntry | EntryAbsence | null | undefined,
): lookup is CurrentEntry {
  return Boolean(lookup && !("absent" in lookup));
}

/** The server Worker's answer when it has no current entry. */
export function entryAbsentResponse(absence: EntryAbsence): Response {
  return new Response(null, {
    status: 404,
    headers: { "cache-control": "no-store", [ENTRY_ABSENT]: absence.absent },
  });
}

/** An entry as the server Worker sends it to another location. */
export function entryResponse(entry: CurrentEntry): Response {
  const json = new Response(JSON.stringify(entry)).body!;
  return new Response(json.pipeThrough(new CompressionStream("gzip")), {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
      [ENTRY_ENCODING]: "gzip",
    },
  });
}

/** How long a location's copy is served without checking it again. */
const RECHECK_MS = 30_000;
/**
 * How recently the server's location must have checked its own copy to hand
 * it to a location that is rechecking. A page is therefore never older than
 * RECHECK_MS + FRESH_WITHIN_MS plus one request after it was revalidated.
 */
const FRESH_WITHIN_MS = 10_000;
/**
 * How long the Cache API may keep a copy nobody asks for. Copies in use are
 * rewritten at every recheck; the Cache API evicts cold ones sooner anyway.
 */
const KEEP_SECONDS = 24 * 60 * 60;
/**
 * How long Workers KV keeps a page. Its key carries the build, so after a
 * deploy nobody reads the old build's pages again, and they are stored until
 * they expire. A page rendered again at least once a day while it is in use
 * needs no more than two days; one that lives longer keeps a week. A page
 * that expires while its build is live is answered by the server, as on any
 * other KV miss, and written again.
 */
const KV_EXPIRATION_TTL_SECONDS = 7 * 24 * 60 * 60;
const KV_SHORT_EXPIRATION_TTL_SECONDS = 2 * 24 * 60 * 60;
const KV_SHORT_MAX_REVALIDATE_SECONDS = 24 * 60 * 60;
/**
 * How far apart the two times of one render can be: `set` stamps its copy
 * after the store took the entry, R2 reports when it was uploaded.
 */
const KV_SAME_RENDER_MS = 10_000;
/**
 * How long after a delete a KV write is not remembered. The same page is
 * deleted from several locations at once, and the slowest of those deletes
 * can land after the new render was written: the next recheck writes it
 * again, and that one is remembered.
 */
const KV_DELETE_SETTLES_MS = 10_000;
const KV_CACHE_TTL_SECONDS = 60;
const KV_MAX_KEY_BYTES = 512;
const KV_MAX_META_BYTES = 1024;
/**
 * How long a purge tombstone stays in a location's Cache API after
 * `revalidatePath` drops a page: slightly longer than KV's 60 s edge cache
 * window so the regenerating location never serves a pre-purge KV copy.
 */
const PURGE_TOMBSTONE_SECONDS = 70;
const CACHE_NAME = "page-cache";
const SOFT_TAG_PREFIX = "_N_T_";

interface Copy {
  value: unknown;
  lastModified: number;
  /** When this copy was last compared with R2 and the tag cache. */
  checkedAt: number;
}

/** A cached page as one location hands it to another. */
export interface CurrentEntry {
  value: unknown;
  lastModified: number;
}

type Entry<Type extends CacheEntryType> = WithLastModified<CacheValue<Type>>;

// OpenNext's settings, where there is a `process` (the edge Worker runs
// without Node compatibility and passes them in).
const setting = (name: string): string | undefined =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.[name];

// The R2 prefix is part of the address, so a second deployment that keeps its
// entries elsewhere in the bucket (a test Worker) never shares copies.
const copyUrl = (
  key: string,
  cacheType: CacheEntryType = "cache",
  prefix = setting("NEXT_INC_CACHE_R2_PREFIX"),
  build = setting("OPEN_NEXT_BUILD_ID"),
) =>
  "http://page-cache.local" +
  `/${prefix ?? "incremental-cache"}` +
  `/${build ?? "no-build-id"}/${encodeURIComponent(key)}.${cacheType}`;

let opened: Promise<Cache> | undefined;
const copies = () => (opened ??= caches.open(CACHE_NAME));

// What a request spent on the page cache, for the entry Worker's
// Server-Timing header (cloudflare/worker.ts): the round trips this file
// exists to avoid, when they do happen. Kept on globalThis because the entry
// and OpenNext's routing layer are bundled separately and each has its own
// copy of this module.
type Marks = WeakMap<object, string[]>;
const marks = ((
  globalThis as { __gitdiagramCacheMarks?: Marks }
).__gitdiagramCacheMarks ??= new WeakMap());

async function timed<T>(name: string, work: () => Promise<T>): Promise<T> {
  let request: object | undefined;
  try {
    request = requestContext().ctx;
  } catch {
    request = undefined;
  }
  const startedAt = Date.now();
  try {
    return await work();
  } finally {
    if (request) {
      const held = marks.get(request) ?? [];
      if (held.length < 8) held.push(`${name};dur=${Date.now() - startedAt}`);
      marks.set(request, held);
    }
  }
}

/** The Server-Timing entries a request's cache work left, if any. */
export function cacheTimings(request: object): string[] {
  return marks.get(request) ?? [];
}

/** Adds a Server-Timing entry to a request (the entry Worker's own hops). */
export function markTiming(request: object, name: string, ms: number): void {
  const held = marks.get(request) ?? [];
  if (held.length < 8) held.push(`${name};dur=${ms}`);
  marks.set(request, held);
}

// The page each request found no copy of in this location (routing Worker
// only). On globalThis for the same reason as the marks.
type Wanted = WeakMap<object, string>;
const wanted = ((
  globalThis as { __gitdiagramEntryWanted?: Wanted }
).__gitdiagramEntryWanted ??= new WeakMap());

/**
 * The key of the page this request's location has no copy of, once: the
 * entry Worker sends it to the server as ENTRY_WANTED.
 */
export function takeWantedEntry(request: object): string | undefined {
  const key = wanted.get(request);
  wanted.delete(request);
  return key;
}

const later = (work: Promise<unknown>) =>
  requestContext().ctx.waitUntil(work.catch(() => undefined));

/**
 * The tags a cached page or route answer carries. Read before the entry is
 * handed to OpenNext, which strips the header from it.
 */
function pageTags(value: unknown): string[] {
  const headers = (value as { meta?: { headers?: Record<string, unknown> } })
    ?.meta?.headers;
  const raw = headers?.["x-next-cache-tags"];
  return typeof raw === "string" && raw ? raw.split(",") : [];
}

interface TagJudge {
  hasBeenRevalidated(tags: string[], lastModified?: number): Promise<boolean>;
  isStale?(tags: string[], lastModified?: number): Promise<boolean>;
}

/** Whether the tag cache still calls an entry written at `lastModified` current. */
async function isCurrent(tags: string[], lastModified: number) {
  if (!tags.length) return true;
  const judge = (globalThis as unknown as { tagCache?: TagJudge }).tagCache;
  if (!judge) return false;
  const [revalidated, stale] = await Promise.all([
    judge.hasBeenRevalidated(tags, lastModified),
    judge.isStale?.(tags, lastModified) ?? false,
  ]);
  return !revalidated && !stale;
}

/**
 * Build-time map of OpenNext 1.20+ route-scoped cache keys (written to
 * `.open-next/build.json` by `scripts/cf-asset-headers.mjs`). When present,
 * `plainPageKey`, `edgePageRequest`, `prepare`, and `withColoPurge` resolve
 * every prerendered and ISR page to its exact `/route-cache/APP_PAGE/...` key.
 */
export interface RouteCacheManifest {
  staticRoutes: Record<string, { key: string; revalidate: number | false }>;
  nonPrerenderedStatic: string[];
  /**
   * `prefix`: a page's keys. `handler`: those of a cached route handler
   * (opengraph-image, diagram.png), which only a purge asks for.
   */
  dynamicRoutes: Array<{
    regex: string;
    prefix: string | null;
    handler?: string;
  }>;
}

interface CompiledRouteCache {
  manifest: RouteCacheManifest;
  nonPrerendered: Set<string>;
  dynamic: Array<{ regex: RegExp; prefix: string | null; handler?: string }>;
  revalidateByKey: Map<string, number | false>;
}

const compiledManifests = new WeakMap<RouteCacheManifest, CompiledRouteCache>();

function compileRouteCache(manifest: RouteCacheManifest): CompiledRouteCache {
  let compiled = compiledManifests.get(manifest);
  if (compiled) return compiled;
  const revalidateByKey = new Map<string, number | false>();
  for (const entry of Object.values(manifest.staticRoutes)) {
    revalidateByKey.set(entry.key, entry.revalidate);
  }
  compiled = {
    manifest,
    nonPrerendered: new Set(manifest.nonPrerenderedStatic),
    dynamic: manifest.dynamicRoutes.map((route) => ({
      regex: new RegExp(route.regex),
      prefix: route.prefix,
      handler: route.handler,
    })),
    revalidateByKey,
  };
  compiledManifests.set(manifest, compiled);
  return compiled;
}

// Stored on globalThis because OpenNext's middleware/server bundles and the
// outer Worker entry (cloudflare/worker.ts, cloudflare/server.ts) each bundle
// their own copy of this module.
export function setRouteCache(manifest: RouteCacheManifest | null | undefined) {
  (
    globalThis as { __gitdiagramRouteCache?: RouteCacheManifest | null }
  ).__gitdiagramRouteCache = manifest ?? null;
}

function activeRouteCache(
  explicit?: RouteCacheManifest | null,
): CompiledRouteCache | null {
  const manifest =
    explicit !== undefined
      ? explicit
      : ((globalThis as { __gitdiagramRouteCache?: RouteCacheManifest | null })
          .__gitdiagramRouteCache ?? null);
  return manifest ? compileRouteCache(manifest) : null;
}

function normalizeRoutePathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function normalizeOpenNextPagePath(pathname: string): string {
  if (/^\/index(\/|$)/.test(pathname)) return `/index${pathname}`;
  if (pathname === "/") return "/index";
  return pathname.startsWith("/") ? pathname : `/${pathname}`;
}

/**
 * Resolves a request pathname to the exact OpenNext incremental-cache key (and
 * prerender `revalidate` default for static routes), or null when the path is
 * not an APP_PAGE cacheable route.
 */
export function resolveRouteCacheEntry(
  pathname: string,
  manifest: RouteCacheManifest,
): { key: string; revalidate?: number | false } | null {
  const compiled = compileRouteCache(manifest);
  const normalized = normalizeRoutePathname(pathname);
  const staticEntry = compiled.manifest.staticRoutes[normalized];
  if (staticEntry) {
    return { key: staticEntry.key, revalidate: staticEntry.revalidate };
  }
  if (compiled.nonPrerendered.has(normalized)) return null;
  for (const route of compiled.dynamic) {
    if (route.regex.test(normalized)) {
      if (!route.prefix) return null;
      return {
        key: `${route.prefix}${normalizeOpenNextPagePath(normalized)}`,
      };
    }
  }
  return null;
}

/** The key of the cached route handler's answer at a path, if it has one. */
function routeAnswerKey(
  pathname: string,
  compiled: CompiledRouteCache,
): string | undefined {
  const normalized = normalizeRoutePathname(pathname);
  const route = compiled.dynamic.find(({ regex }) => regex.test(normalized));
  return route?.handler
    ? `${route.handler}${normalizeOpenNextPagePath(normalized)}`
    : undefined;
}

function fallbackRevalidateForKey(
  key: string,
  explicit?: RouteCacheManifest | null,
): number | false | undefined {
  return activeRouteCache(explicit)?.revalidateByKey.get(key);
}

/**
 * Extracts preloadable local fonts and stylesheets from a cached HTML page's
 * `<head>` into an RFC 8288 `Link` header so Cloudflare 103 Early Hints (and
 * HTTP/2 header parsing) can start fetching critical assets a full RTT sooner.
 */
const SAFE_NEXT_STATIC_HREF = /^\/_next\/static\/[A-Za-z0-9_.~/-]+$/;

export function extractEarlyHintsLink(html: string): string | null {
  const headEnd = html.indexOf("</head>");
  if (headEnd === -1) return null;
  const head = html.slice(0, Math.min(headEnd, 32_768));
  const links: string[] = [];
  const seen = new Set<string>();
  let fonts = 0;
  let styles = 0;
  const tagRe = /<link\b([^>]+)>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(head)) !== null) {
    const attrs = match[1]!;
    const rel = /\brel=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
    const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1];
    if (!href || !SAFE_NEXT_STATIC_HREF.test(href) || seen.has(href)) continue;
    if (rel === "preload") {
      const as = /\bas=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
      if (as === "font" && fonts < 2) {
        seen.add(href);
        fonts += 1;
        links.push(
          `<${href}>; rel=preload; as=font; crossorigin; type=font/woff2`,
        );
      }
    } else if (rel === "stylesheet" && styles < 4) {
      seen.add(href);
      styles += 1;
      links.push(`<${href}>; rel=preload; as=style`);
    }
  }
  return links.length ? links.join(", ") : null;
}

const VARY_HEADER =
  "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url";
const NEXT_SEGMENT_PREFETCH_HEADER = "next-router-segment-prefetch";
const NEXT_PRERENDER_HEADER = "x-nextjs-prerender";
const NEXT_POSTPONED_HEADER = "x-nextjs-postponed";
// On a page's finished response in the Cache API: what `answerFromCopy`
// needs to know about the entry it was made from.
const READY_LAST_MODIFIED = "x-copy-last-modified";
const READY_CHECKED_AT = "x-copy-checked-at";
const READY_REVALIDATE = "x-copy-revalidate";
const READY_CONTENT_TYPE = "x-copy-content-type";
const READY_ENCODING = "x-copy-encoding";
const READY_PURGED_AT = "x-copy-purged-at";

// Responses whose body is already gzip-compressed and created with Cloudflare's
// `encodeBody: "manual"`. Tracked on globalThis so `visitorResponse` preserves
// `encodeBody: "manual"` when cloning headers without double-compressing.
const manualEncoded = ((
  globalThis as { __gitdiagramManualEncoded?: WeakSet<Response> }
).__gitdiagramManualEncoded ??= new WeakSet<Response>());

function markManualEncodedResponse(response: Response): Response {
  manualEncoded.add(response);
  return response;
}

export function isManualEncodedResponse(response: Response): boolean {
  return manualEncoded.has(response);
}

function manualEncodedResponse(
  body: BodyInit | null,
  init: ResponseInit,
): Response {
  return markManualEncodedResponse(
    new Response(body, {
      ...init,
      encodeBody: "manual",
    } as ResponseInit),
  );
}

/** Whether a request's `Accept-Encoding` accepts gzip (respecting `q=0`). */
export function acceptsGzip(acceptEncoding: string | null): boolean {
  if (!acceptEncoding) return false;
  let wildcard = false;
  for (const rawPart of acceptEncoding.split(",")) {
    const [rawName, ...params] = rawPart.trim().toLowerCase().split(";");
    const name = rawName?.trim();
    if (!name) continue;
    let q = 1;
    for (const param of params) {
      const match = /^q\s*=\s*([0-9.]+)$/.exec(param.trim());
      if (match) q = Number(match[1]);
    }
    if (name === "gzip" || name === "x-gzip") return q > 0;
    if (name === "*") wildcard = q > 0;
  }
  return wildcard;
}

/**
 * What the visitor's browser said it accepts. Cloudflare rewrites a Worker's
 * `Accept-Encoding` to what it can encode itself and keeps the visitor's own
 * in `request.cf.clientAcceptEncoding`.
 */
function visitorAcceptEncoding(request: Request): string | null {
  const client = (
    request as Request & { cf?: { clientAcceptEncoding?: unknown } }
  ).cf?.clientAcceptEncoding;
  return typeof client === "string"
    ? client
    : request.headers.get("accept-encoding");
}

export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Response(text).body!.pipeThrough(
    new CompressionStream("gzip"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function gunzipResponseBody(
  bytes: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const stream =
    bytes instanceof ReadableStream
      ? bytes
      : new Response(bytes as BodyInit).body!;
  return stream.pipeThrough(
    new DecompressionStream("gzip") as unknown as ReadableWritablePair<
      Uint8Array,
      Uint8Array
    >,
  );
}

/**
 * Returns a response from pre-compressed gzip bytes: served directly with
 * `Content-Encoding: gzip` + `encodeBody: "manual"` when the client accepts
 * gzip (avoiding per-request re-compression), or decompressed on the fly when
 * it does not.
 */
export function responseFromGzip(
  request: Request,
  gzipped: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
  headers: Headers,
): Response {
  // Either way the body depends on what the visitor accepts.
  const vary = headers.get("vary");
  if (!vary) headers.set("vary", "Accept-Encoding");
  else if (!/\baccept-encoding\b/i.test(vary))
    headers.set("vary", `${vary}, Accept-Encoding`);
  if (acceptsGzip(visitorAcceptEncoding(request))) {
    headers.set("content-encoding", "gzip");
    return manualEncodedResponse(gzipped as BodyInit, { status: 200, headers });
  }
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(gunzipResponseBody(gzipped), { status: 200, headers });
}

interface AppPageValue {
  type?: unknown;
  html?: unknown;
  rsc?: unknown;
  segmentData?: Record<string, unknown>;
  revalidate?: unknown;
  meta?: { status?: unknown; headers?: Record<string, unknown> };
}

/**
 * What a location keeps of an entry: the entry itself, for OpenNext's
 * routing layer, and for an App Router page its HTML, RSC payload, and segment
 * prefetch payloads as finished responses, which the edge Worker sends without
 * parsing the full entry (`answerFromCopy`). Made before the entry is handed
 * to OpenNext, which mutates it.
 */
interface Prepared {
  body: string;
  /**
   * False for an entry that carries a cookie or says it is private or not
   * to be stored: no location keeps a copy of it and Workers KV never sees
   * it, so it is never answered to anyone but the request that made it.
   */
  shareable: boolean;
  page: {
    html: string;
    rsc: string | null;
    segments: Record<string, string> | null;
    earlyHintsLink: string | null;
    headers: Record<string, string>;
    revalidate: string;
    lastModified: number;
  } | null;
}

/**
 * Whether a cached page's headers mark it as one visitor's: a cookie set, or
 * a cache directive that forbids shared copies.
 */
function isPersonalHeaders(
  headers: Record<string, unknown> | null | undefined,
): boolean {
  for (const [name, held] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (lower === "set-cookie") return true;
    if (
      lower === "cache-control" &&
      /\b(?:private|no-store)\b/i.test(
        Array.isArray(held) ? held.join(",") : String(held),
      )
    )
      return true;
  }
  return false;
}

function isPersonalEntry(value: unknown): boolean {
  return isPersonalHeaders((value as AppPageValue)?.meta?.headers);
}

function prepare(
  value: unknown,
  lastModified: number,
  fallbackRevalidate?: number | false,
): Prepared {
  if (isPersonalEntry(value)) return { body: "", shareable: false, page: null };
  const body = JSON.stringify({
    value,
    lastModified,
    checkedAt: Date.now(),
  } as Copy);
  const entry = value as AppPageValue;
  const status = entry?.meta?.status;
  const revalidate =
    entry?.revalidate !== undefined ? entry.revalidate : fallbackRevalidate;
  // The pages `answerFromCopy` answers: an app page that rendered with 200
  // and says how long it lives (either on the entry or in the build manifest).
  if (
    entry?.type !== "app" ||
    typeof entry.html !== "string" ||
    (status !== undefined && status !== 200) ||
    !(
      revalidate === false ||
      (typeof revalidate === "number" && revalidate > 0)
    )
  )
    return { body, shareable: true, page: null };
  const headers: Record<string, string> = {};
  for (const [name, held] of Object.entries(entry.meta?.headers ?? {})) {
    const lower = name.toLowerCase();
    if (
      lower !== "x-next-cache-tags" &&
      lower !== "x-middleware-set-cookie" &&
      typeof held === "string"
    )
      headers[name] = held;
  }
  let segments: Record<string, string> | null = null;
  if (entry.segmentData && typeof entry.segmentData === "object") {
    const valid: Record<string, string> = {};
    let count = 0;
    for (const [seg, data] of Object.entries(entry.segmentData)) {
      if (typeof data === "string") {
        valid[seg] = data;
        count += 1;
      }
    }
    if (count > 0) segments = valid;
  }
  return {
    body,
    shareable: true,
    page: {
      html: entry.html,
      rsc: typeof entry.rsc === "string" ? entry.rsc : null,
      segments,
      earlyHintsLink: extractEarlyHintsLink(entry.html),
      headers,
      revalidate: String(revalidate),
      lastModified,
    },
  };
}

async function md5(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "MD5",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Where a location's copies live: the build and the R2 prefix they are of. */
interface Where {
  prefix?: string;
  build?: string;
}

const readyUrl = (key: string, where: Where = {}) =>
  `${copyUrl(key, "cache", where.prefix, where.build)}.html`;
const readyRscUrl = (key: string, where: Where = {}) =>
  `${copyUrl(key, "cache", where.prefix, where.build)}.rsc`;
const readySegmentsUrl = (key: string, where: Where = {}) =>
  `${copyUrl(key, "cache", where.prefix, where.build)}.seg.json`;

interface KvPageMeta {
  v: 2;
  /** Lengths in bytes of the three gzip streams, omitted for HTML alone. */
  parts?: [number, number, number];
  rscEtag?: string;
  enc: "gzip";
  lm: number;
  wa: number;
  rv: string;
  et?: string;
  lk?: string;
  hd?: Record<string, string>;
}

export async function kvPageKey(
  key: string,
  where: Where = {},
): Promise<string> {
  const prefix =
    where.prefix ?? setting("NEXT_INC_CACHE_R2_PREFIX") ?? "incremental-cache";
  const build = where.build ?? setting("OPEN_NEXT_BUILD_ID") ?? "no-build-id";
  const base = `p:${prefix}:${build}:b:`;
  const direct = `${base}${key}`;
  if (new TextEncoder().encode(direct).byteLength <= KV_MAX_KEY_BYTES) {
    return direct;
  }
  return `${base}md5:${await md5(key)}`;
}

function fitKvMetadata(key: string, meta: KvPageMeta): KvPageMeta | null {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(JSON.stringify(meta)).byteLength;
  if (bytes <= KV_MAX_META_BYTES) return meta;
  if (meta.lk) {
    const withoutLink: KvPageMeta = { ...meta };
    delete withoutLink.lk;
    if (
      encoder.encode(JSON.stringify(withoutLink)).byteLength <=
      KV_MAX_META_BYTES
    )
      return withoutLink;
  }
  console.error(
    JSON.stringify({
      event: "colo_cache.kv_metadata_too_large",
      key,
      bytes,
    }),
  );
  return null;
}

/** How long KV keeps a page: the write and its renewal both go by this. */
function kvTtlSeconds(page: NonNullable<Prepared["page"]>): number {
  // "false" (never rendered again) is not a number, so it keeps the week.
  return Number(page.revalidate) <= KV_SHORT_MAX_REVALIDATE_SECONDS
    ? KV_SHORT_EXPIRATION_TTL_SECONDS
    : KV_EXPIRATION_TTL_SECONDS;
}

/**
 * What this location last did to a page in KV, for all its isolates: wrote
 * this version, or deleted the page. An entry of its own in the Cache API
 * rather than a field on the copy: `set` writes the copy before its KV write
 * is done, so a field would mean writing the whole copy a second time (over
 * whatever a recheck put there meanwhile). This is a few bytes, once per KV
 * write.
 */
type KvMark =
  | { hash: string; lastModified: number; writtenAt: number }
  | { deletedAt: number };

const kvMarkUrl = (key: string, where: Where = {}) =>
  `${copyUrl(key, "cache", where.prefix, where.build)}.kv`;

async function readKvMark(
  key: string,
  where: Where,
): Promise<KvMark | undefined> {
  try {
    const held = await (await copies()).match(kvMarkUrl(key, where));
    return held ? ((await held.json()) as KvMark) : undefined;
  } catch {
    // Unknown: the page is written again.
    return undefined;
  }
}

async function writeKvMark(
  key: string,
  where: Where,
  mark: KvMark,
  keepSeconds: number,
): Promise<void> {
  try {
    await (
      await copies()
    ).put(
      kvMarkUrl(key, where),
      new Response(JSON.stringify(mark), {
        headers: {
          "content-type": "application/json",
          "cache-control": `max-age=${keepSeconds}`,
        },
      }),
    );
  } catch {
    // Not remembered: the page is written again.
  }
}

/** After a delete, the page's next version (or this one again) is written. */
const forgetKvWrite = (key: string, where: Where = {}) =>
  writeKvMark(
    key,
    where,
    { deletedAt: Date.now() },
    KV_DELETE_SETTLES_MS / 1000,
  );

/** Everything of a page that goes into KV, but for its times. */
const kvPageHash = (
  page: NonNullable<Prepared["page"]>,
  compressed: CompressedPage,
) =>
  md5(
    JSON.stringify([
      compressed.htmlEtag,
      compressed.rscEtag,
      page.segments,
      page.headers,
      page.revalidate,
    ]),
  );

interface CompressedPage {
  htmlGz: Uint8Array;
  htmlEtag: string;
  rscGz: Uint8Array | null;
  rscEtag: string | null;
  segmentsGz: Uint8Array | null;
}

async function compressPage(
  page: NonNullable<Prepared["page"]>,
): Promise<CompressedPage> {
  const [htmlGz, htmlMd5, rscGz, rscMd5, segmentsGz] = await Promise.all([
    gzipText(page.html),
    md5(page.html),
    page.rsc !== null ? gzipText(page.rsc) : Promise.resolve(null),
    page.rsc !== null ? md5(page.rsc) : Promise.resolve(null),
    page.segments
      ? gzipText(JSON.stringify(page.segments))
      : Promise.resolve(null),
  ]);
  return {
    htmlGz,
    htmlEtag: `"${htmlMd5}"`,
    rscGz,
    rscEtag: rscMd5 !== null ? `"${rscMd5}"` : null,
    segmentsGz,
  };
}

function currentKv(bindings?: {
  PAGE_CACHE_KV?: KvNamespace;
}): KvNamespace | undefined {
  if (bindings) return bindings.PAGE_CACHE_KV;
  try {
    return requestContext().env.PAGE_CACHE_KV;
  } catch {
    return undefined;
  }
}

/** Keep the three representations atomic in KV. Only the requested gzip
 * stream reaches this location's cache and the browser. */
function kvPagePart(
  value: ArrayBuffer,
  meta: KvPageMeta,
  kind: "html" | "rsc" | "segment",
): ArrayBuffer | null {
  if (meta.parts === undefined) return kind === "html" ? value : null;
  if (
    !Array.isArray(meta.parts) ||
    meta.parts.length !== 3 ||
    !meta.parts.every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    return null;
  const [html, rsc, segments] = meta.parts;
  if (!html || html + rsc + segments !== value.byteLength) return null;
  if (kind === "html") return value.slice(0, html);
  if (kind === "rsc") return rsc ? value.slice(html, html + rsc) : null;
  return segments ? value.slice(html + rsc) : null;
}

async function writeKvPage(
  kv: KvNamespace,
  key: string,
  page: NonNullable<Prepared["page"]>,
  compressed: CompressedPage,
  where: Where = {},
  force = false,
): Promise<void> {
  const ttl = kvTtlSeconds(page);
  const hash = await kvPageHash(page, compressed);
  if (!force) {
    const mark = await readKvMark(key, where);
    // The hash tells a new render from this one, the time a new render that
    // came out the same (KV's would run out early). Past half its life in KV
    // the page is written again, or it would expire while still in use.
    if (
      mark &&
      "hash" in mark &&
      mark.hash === hash &&
      Math.abs(mark.lastModified - page.lastModified) <= KV_SAME_RENDER_MS &&
      Date.now() - mark.writtenAt < (ttl * 1000) / 2
    )
      return;
  }
  const { htmlGz, rscGz, segmentsGz, htmlEtag, rscEtag } = compressed;
  const h = htmlGz.byteLength;
  const r = rscGz?.byteLength ?? 0;
  const s = segmentsGz?.byteLength ?? 0;
  const metadata = fitKvMetadata(key, {
    v: 2,
    enc: "gzip",
    lm: page.lastModified,
    wa: Date.now(),
    rv: page.revalidate,
    et: htmlEtag,
    ...(rscEtag && { rscEtag }),
    ...(r || s ? { parts: [h, r, s] as [number, number, number] } : {}),
    ...(page.earlyHintsLink && { lk: page.earlyHintsLink }),
    ...(Object.keys(page.headers).length && { hd: page.headers }),
  });
  if (!metadata) return;
  let value = htmlGz;
  if (r || s) {
    value = new Uint8Array(h + r + s);
    value.set(htmlGz);
    if (rscGz) value.set(rscGz, h);
    if (segmentsGz) value.set(segmentsGz, h + r);
  }
  try {
    await kv.put(await kvPageKey(key, where), value, {
      expirationTtl: ttl,
      metadata,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "colo_cache.kv_write_failed",
        key,
        error: error instanceof Error ? error.message : "unknown",
      }),
    );
    // Not remembered: the next recheck tries again.
    return;
  }
  const mark = await readKvMark(key, where);
  if (
    mark &&
    "deletedAt" in mark &&
    Date.now() - mark.deletedAt < KV_DELETE_SETTLES_MS
  )
    return;
  await writeKvMark(
    key,
    where,
    { hash, lastModified: page.lastModified, writtenAt: Date.now() },
    ttl / 2,
  );
}

// Next.js scopes every route handler's answer (llms.txt, opengraph-image,
// diagram.png) under this prefix. KV only holds App Router pages, so there is
// never anything of theirs to delete. The key decides, not the lack of a page
// to share: a page that turns into a not-found, a redirect, an error or one
// visitor's own answer has none either, and its old KV copy must go.
const ROUTE_ANSWER_KEY = "/route-cache/APP_ROUTE/";

async function deleteKvPages(
  kv: KvNamespace | undefined,
  allKeys: string[],
  where: Where = {},
): Promise<void> {
  const keys = allKeys.filter((key) => !key.startsWith(ROUTE_ANSWER_KEY));
  if (!kv || !keys.length) return;
  await Promise.all(
    keys.map(async (key) => {
      // Alongside the delete, which `revalidatePath` waits for.
      const forgotten = forgetKvWrite(key, where);
      try {
        await kv.delete(await kvPageKey(key, where));
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "colo_cache.kv_delete_failed",
            key,
            error: error instanceof Error ? error.message : "unknown",
          }),
        );
      }
      await forgotten;
    }),
  );
}

async function writeCopy(
  key: string,
  cacheType: CacheEntryType | undefined,
  prepared: Prepared,
  where: Where = {},
  options: { kv?: KvNamespace; writeKv?: boolean } = {},
): Promise<CompressedPage | null> {
  const cache = await copies();
  if (!prepared.shareable) {
    // One visitor's page: whatever this location held of it goes, and no
    // copy is made (Workers KV is never written).
    console.error(
      JSON.stringify({ event: "colo_cache.personal_entry_not_shared", key }),
    );
    await Promise.all([
      cache.delete(copyUrl(key, cacheType, where.prefix, where.build)),
      cache.delete(readyUrl(key, where)),
      cache.delete(readyRscUrl(key, where)),
      cache.delete(readySegmentsUrl(key, where)),
    ]);
    return null;
  }
  const keep = { "cache-control": `max-age=${KEEP_SECONDS}` };
  const writes: Promise<unknown>[] = [
    cache.put(
      copyUrl(key, cacheType, where.prefix, where.build),
      new Response(prepared.body, {
        headers: { "content-type": "application/json", ...keep },
      }),
    ),
  ];
  let compressed: CompressedPage | null = null;
  if ((cacheType ?? "cache") === "cache") {
    const { page } = prepared;
    if (page) {
      compressed = await compressPage(page);
      const checkedAt = String(Date.now());
      const sharedMeta = {
        "x-opennext-cache": "HIT",
        ...page.headers,
        vary: VARY_HEADER,
        [READY_LAST_MODIFIED]: String(page.lastModified),
        [READY_CHECKED_AT]: checkedAt,
        [READY_REVALIDATE]: page.revalidate,
        [READY_ENCODING]: "gzip",
        ...keep,
      };
      const htmlHeaders: Record<string, string> = {
        ...sharedMeta,
        etag: compressed.htmlEtag,
        "content-type": "application/octet-stream",
        [READY_CONTENT_TYPE]: "text/html; charset=utf-8",
      };
      if (page.earlyHintsLink && !("link" in page.headers)) {
        htmlHeaders.link = page.earlyHintsLink;
      }
      writes.push(
        cache.put(
          readyUrl(key, where),
          new Response(compressed.htmlGz as BodyInit, { headers: htmlHeaders }),
        ),
      );
      if (compressed.rscGz !== null && compressed.rscEtag !== null) {
        writes.push(
          cache.put(
            readyRscUrl(key, where),
            new Response(compressed.rscGz as BodyInit, {
              headers: {
                ...sharedMeta,
                etag: compressed.rscEtag,
                "content-type": "application/octet-stream",
                [READY_CONTENT_TYPE]: "text/x-component",
              },
            }),
          ),
        );
      } else {
        writes.push(cache.delete(readyRscUrl(key, where)));
      }
      if (compressed.segmentsGz !== null) {
        writes.push(
          cache.put(
            readySegmentsUrl(key, where),
            new Response(compressed.segmentsGz as BodyInit, {
              headers: {
                ...sharedMeta,
                "content-type": "application/octet-stream",
                [READY_CONTENT_TYPE]: "application/json",
              },
            }),
          ),
        );
      } else {
        writes.push(cache.delete(readySegmentsUrl(key, where)));
      }
    } else {
      writes.push(
        cache.delete(readyUrl(key, where)),
        cache.delete(readyRscUrl(key, where)),
        cache.delete(readySegmentsUrl(key, where)),
      );
      if (options.writeKv && options.kv) {
        writes.push(deleteKvPages(options.kv, [key], where));
      }
    }
  }
  if (
    options.writeKv &&
    options.kv &&
    (cacheType ?? "cache") === "cache" &&
    prepared.page &&
    compressed
  ) {
    // After the response: a cold location's visitor may be waiting for this
    // recheck, and neither the mark nor KV is theirs to wait for.
    later(writeKvPage(options.kv, key, prepared.page, compressed, where));
  }
  await Promise.all(writes);
  return compressed;
}

/**
 * Removes this location's copy of a page (all ready forms included). When
 * `tombstone` is true (KV tier active), leaves short-lived purge markers on
 * the ready keys so this location ignores any unpropagated pre-purge KV copy.
 */
async function dropCopy(key: string, where: Where = {}, tombstone = false) {
  const cache = await copies();
  if (tombstone) {
    const purgedHeaders = {
      "cache-control": `max-age=${PURGE_TOMBSTONE_SECONDS}`,
      [READY_PURGED_AT]: String(Date.now()),
    };
    await Promise.all([
      cache.delete(copyUrl(key, "cache", where.prefix, where.build)),
      cache.put(
        readyUrl(key, where),
        new Response(null, { headers: purgedHeaders }),
      ),
      cache.put(
        readyRscUrl(key, where),
        new Response(null, { headers: purgedHeaders }),
      ),
      cache.put(
        readySegmentsUrl(key, where),
        new Response(null, { headers: purgedHeaders }),
      ),
    ]);
    return;
  }
  await Promise.all([
    cache.delete(copyUrl(key, "cache", where.prefix, where.build)),
    cache.delete(readyUrl(key, where)),
    cache.delete(readyRscUrl(key, where)),
    cache.delete(readySegmentsUrl(key, where)),
  ]);
}

/**
 * The largest entry a location keeps a copy of, in characters of its main
 * text. A copy is one more serialized string of the entry in the isolate's
 * memory (two bytes a character), next to the one R2 is given, and an
 * isolate that passes 128 MB is killed with every request it is running. The
 * sitemaps were the entry this was for (8 MB until 2026-11-09, now
 * about 7 MB, so they get no copies, see SITEMAP_PAGE_SIZE); pages
 * are 60 to 400 KB.
 */
const MAX_COPY_CHARS = 1_500_000;

function isTooBigToCopy(value: unknown): boolean {
  const entry = value as { html?: unknown; body?: unknown; rsc?: unknown };
  return [entry?.html, entry?.body, entry?.rsc].some(
    (part) => typeof part === "string" && part.length > MAX_COPY_CHARS,
  );
}

/** Removes this location's copies of the given page keys. */
async function dropCopies(keys: string[], tombstone = false) {
  try {
    await Promise.all(keys.map((key) => dropCopy(key, {}, tombstone)));
  } catch {
    // Rechecks catch up.
  }
}

/**
 * Tells the server Worker next to the data to drop its copies too. A page is
 * revalidated wherever the request that changed it ran (a diagram run ends
 * where its visitor is), but a location without a copy is answered from the
 * copies there: left alone, they would hand the old page out for up to
 * RECHECK_MS more.
 */
async function dropCopiesAtTheServer(keys: string[]) {
  try {
    const { env } = requestContext();
    if (!env.PLACED_SERVER || !env.CRON_SECRET) return;
    const response = await env.PLACED_SERVER.fetch(
      new Request(
        new URL(CACHE_ENTRY_PATH, env.SITE_ORIGIN ?? "https://gitdiagram.com"),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${env.CRON_SECRET}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ drop: keys }),
        },
      ),
    );
    await response.body?.cancel();
  } catch {
    // Rechecks catch up.
  }
}

// The Worker every request reaches (cloudflare/worker.ts sets the flag) only
// routes and answers cached pages: it reads entries from the server Worker,
// never from R2, and never writes one.
const routesOnly = () =>
  (globalThis as { __GITDIAGRAM_ROUTING_WORKER__?: boolean })
    .__GITDIAGRAM_ROUTING_WORKER__ === true;

// OpenNext looks for a cached page whenever a path has the shape of a
// prerendered route, and `/api/video` or `/phx9a/e` have the shape of
// `/[username]/[repo]`. In the routing Worker that lookup would be a round
// trip for nothing on every API call and analytics event: the site's own
// first segments are never cached pages there.
// Sitemaps are cached pages, but megabytes each and asked for by crawlers
// only: copying one into every location would cost the server's isolate tens
// of megabytes at a time (see MAX_COPY_CHARS). The server answers them.
// The path is matched after the route OpenNext names an entry by
// (`/route-cache/APP_ROUTE/<sha256>/$/sitemap/0.xml`).
const NEVER_PAGES =
  /^(?:\/route-cache\/[A-Z_]+\/[^/]+\/\$)?\/(?:(?:api|phx9a|out|mcp|sitemap|__gitdiagram)(?:\/|$)|sitemap-\d+\.xml$)/;

/** The entry in a server Worker's answer (see `entryResponse`). */
async function readEntry(response: Response): Promise<CurrentEntry | null> {
  // The server gzips the entry itself (see ENTRY_ENCODING).
  const body =
    response.headers.get(ENTRY_ENCODING) === "gzip" && response.body
      ? response.body.pipeThrough(new DecompressionStream("gzip"))
      : response.body;
  const entry = (await new Response(body).json()) as CurrentEntry;
  return entry?.value && typeof entry.lastModified === "number" ? entry : null;
}

// The entry the server just answered a request with, by request: the routing
// layer runs again for that request and must find the entry whether or not
// the Cache API already shows the copy written from it. On globalThis for the
// same reason as the marks.
type Handed = WeakMap<object, { key: string; entry: CurrentEntry }>;
const handed = ((
  globalThis as { __gitdiagramEntryHanded?: Handed }
).__gitdiagramEntryHanded ??= new WeakMap());

/**
 * Takes the entry the server answered an ENTRY_WANTED request with: it
 * becomes this location's copy (written after the response) and the answer
 * to this request's next look in the cache. False when it could not be read.
 */
export async function keepEntryFromServer(
  request: { waitUntil(promise: Promise<unknown>): void },
  key: string,
  response: Response,
): Promise<boolean> {
  try {
    const entry = await readEntry(response);
    if (!entry) return false;
    // Serialized now: OpenNext mutates the entry it is given.
    const prepared = prepare(
      entry.value,
      entry.lastModified,
      fallbackRevalidateForKey(key),
    );
    request.waitUntil(writeCopy(key, "cache", prepared).catch(() => undefined));
    handed.set(request, { key, entry });
    return true;
  } catch {
    return false;
  }
}

/**
 * Asks the server Worker for a page's entry, to recheck this location's
 * copy. An absence says why there is none (see ENTRY_ABSENT). Undefined: the
 * server could not be asked.
 */
async function readFromServer(
  key: string,
  fresh: boolean,
  bindings?: ReturnType<RequestContext>["env"],
): Promise<CurrentEntry | EntryAbsence | undefined> {
  try {
    const env = bindings ?? requestContext().env;
    if (!env.SERVER || !env.CRON_SECRET) return undefined;
    const url = new URL(
      CACHE_ENTRY_PATH,
      env.SITE_ORIGIN ?? "https://gitdiagram.com",
    );
    url.searchParams.set("key", key);
    if (fresh) url.searchParams.set("fresh", "1");
    const headers = new Headers({
      authorization: `Bearer ${env.CRON_SECRET}`,
    });
    if (env.SERVER_VERSION_OVERRIDE)
      headers.set(
        "Cloudflare-Workers-Version-Overrides",
        env.SERVER_VERSION_OVERRIDE,
      );
    const response = await env.SERVER.fetch(new Request(url, { headers }));
    if (response.status === 404) {
      await response.body?.cancel();
      // A server without the header (an older version during a deploy) is
      // taken at its weakest word: nothing could be read.
      return {
        absent:
          response.headers.get(ENTRY_ABSENT) === "invalidated"
            ? "invalidated"
            : "missing",
      };
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return undefined;
    }
    return (await readEntry(response)) ?? undefined;
  } catch {
    return undefined;
  }
}

// Pages a request already looked for in the store and did not find: the
// server looks once for the visitor's location (`entryForLocation`) and the
// render that follows would look again.
const absent = new WeakMap<object, Set<string>>();

// Rechecks under way in this isolate, so a burst of hits starts one.
const rechecking = new Set<string>();

class ColoCache implements IncrementalCache {
  name: string;
  constructor(private store: IncrementalCache) {
    this.name = store.name;
  }

  async get<Type extends CacheEntryType = "cache">(
    key: string,
    cacheType?: Type,
  ): Promise<Entry<Type> | null> {
    const isPage = (cacheType ?? "cache") === "cache";
    const routing = routesOnly();
    if (routing && (!isPage || NEVER_PAGES.test(key))) return null;
    const url = copyUrl(key, cacheType);
    try {
      const cache = await copies();
      const held = await cache.match(url);
      if (held) {
        const copy = (await held.json()) as Copy;
        if (Date.now() - copy.checkedAt > RECHECK_MS && !rechecking.has(url)) {
          rechecking.add(url);
          later(
            this.recheck(key, cacheType, pageTags(copy.value)).finally(() =>
              rechecking.delete(url),
            ),
          );
        }
        return {
          value: copy.value,
          lastModified: copy.lastModified,
          // A page's copy was current when it was written and is rechecked
          // on the schedule above. Data-cache entries are only read during a
          // render, with tags the caller knows and this wrapper does not, so
          // they stay the tag cache's call.
          shouldBypassTagCache: isPage,
        } as Entry<Type>;
      }
    } catch {
      // The Cache API is an optimisation: fall through.
    }

    if (routing) {
      const request = requestContext().ctx;
      const given = handed.get(request);
      if (given?.key === key) {
        handed.delete(request);
        // The server only hands out entries the tag cache calls current.
        return {
          value: given.entry.value,
          lastModified: given.entry.lastModified,
          shouldBypassTagCache: true,
        } as Entry<Type>;
      }
      // No copy here. The request goes on to the server marked with this
      // key: it answers with the entry if it has a current one, and the
      // entry Worker keeps that and comes back here (cloudflare/worker.ts).
      wanted.set(request, key);
      return null;
    }

    if (isPage && absent.get(requestContext().ctx)?.has(key)) return null;
    const entry = await timed("r2", () => this.store.get(key, cacheType));
    if (!entry?.value || typeof entry.lastModified !== "number") return null;
    // Serialized now: OpenNext mutates the entry it is given.
    if (isTooBigToCopy(entry.value)) return entry;
    const tags = pageTags(entry.value);
    const prepared = prepare(
      entry.value,
      entry.lastModified,
      fallbackRevalidateForKey(key),
    );
    const lastModified = entry.lastModified;
    const kv = currentKv();
    later(
      (async () => {
        if (!isPage || (await isCurrent(tags, lastModified)))
          await writeCopy(
            key,
            cacheType,
            prepared,
            {},
            { kv, writeKv: isPage },
          );
      })(),
    );
    return entry;
  }

  /**
   * Brings this location's copy in line with the store and the tag cache,
   * and returns the entry if it is current, else why not.
   *
   * Only a revalidation (the tag cache's word, or the server's) removes the
   * page's copies in Workers KV: a page R2 has nothing for (never rendered,
   * or a read that failed) only loses this location's own copy, so a
   * failing read never empties the global tier.
   */
  private async recheck(
    key: string,
    cacheType: CacheEntryType | undefined,
    heldTags: string[],
  ): Promise<CurrentEntry | EntryAbsence> {
    const kv = currentKv();
    const isPage = (cacheType ?? "cache") === "cache";
    const drop = async (
      absent: EntryAbsence["absent"],
    ): Promise<EntryAbsence> => {
      if (isPage) {
        const invalidated = absent === "invalidated";
        await Promise.all([
          dropCopy(key, {}, invalidated && Boolean(kv)),
          invalidated && !routesOnly()
            ? deleteKvPages(kv, [key])
            : Promise.resolve(),
        ]);
      } else {
        await (await copies()).delete(copyUrl(key, cacheType));
      }
      return { absent };
    };
    if (routesOnly()) {
      const entry = await readFromServer(key, true);
      // The server could not be asked: the copy stays as it is.
      if (entry === undefined) return { absent: "missing" };
      if (!isCurrentEntry(entry)) return drop(entry.absent);
      await writeCopy(
        key,
        cacheType,
        prepare(entry.value, entry.lastModified, fallbackRevalidateForKey(key)),
      );
      return entry;
    }
    const entry = await this.store.get(key, cacheType);
    if (!entry?.value || typeof entry.lastModified !== "number") {
      const request = requestContext().ctx;
      absent.set(request, (absent.get(request) ?? new Set()).add(key));
      return drop("missing");
    }
    const tags = pageTags(entry.value);
    const current =
      !isPage ||
      (await isCurrent(tags.length ? tags : heldTags, entry.lastModified));
    // Revalidated: the next request reads R2 and takes the tag cache's
    // verdict (a fresh render, or the old page while one is made).
    if (!current) return drop("invalidated");
    // One visitor's page is never handed to another location.
    if (isPage && isPersonalEntry(entry.value)) return drop("missing");
    if (!isTooBigToCopy(entry.value))
      await writeCopy(
        key,
        cacheType,
        prepare(entry.value, entry.lastModified, fallbackRevalidateForKey(key)),
        {},
        { kv, writeKv: isPage },
      );
    return { value: entry.value, lastModified: entry.lastModified };
  }

  /**
   * A page's entry for another location (the routing Worker asks through
   * CACHE_ENTRY_PATH), or why there is none (see ENTRY_ABSENT). It comes
   * from this location's copy while that is trusted, else from R2 and the
   * tag cache (which also brings the copy here in line). `fresh`: the asking
   * location is rechecking its own copy.
   */
  async entryForLocation(
    key: string,
    fresh: boolean,
  ): Promise<CurrentEntry | EntryAbsence> {
    let copy: Copy | undefined;
    try {
      const held = await (await copies()).match(copyUrl(key, "cache"));
      copy = held ? ((await held.json()) as Copy) : undefined;
    } catch {
      copy = undefined;
    }
    // A location rechecking its own copy still takes one checked here in
    // the last few seconds: many locations recheck a popular page at once.
    const trustedFor = fresh ? FRESH_WITHIN_MS : RECHECK_MS;
    if (
      copy &&
      Date.now() - copy.checkedAt <= trustedFor &&
      !isPersonalEntry(copy.value)
    ) {
      // Nothing for KV here: whatever wrote this copy wrote the page there
      // too, and a write that failed is the next recheck's to repeat.
      return { value: copy.value, lastModified: copy.lastModified };
    }
    return this.recheck(key, "cache", copy ? pageTags(copy.value) : []);
  }

  async set<Type extends CacheEntryType = "cache">(
    key: string,
    value: CacheValue<Type>,
    cacheType?: Type,
  ): Promise<void> {
    await this.store.set(key, value, cacheType);
    if (isTooBigToCopy(value)) return;
    const kv = currentKv();
    const isPage = (cacheType ?? "cache") === "cache";
    const prepared = prepare(value, Date.now(), fallbackRevalidateForKey(key));
    // After the store, so the two serialized strings are never held at once.
    // Cache API write is awaited locally; KV write runs in waitUntil using the
    // already-compressed buffers so the visitor's render response is never
    // delayed by KV latency and we never compress twice.
    const compressed = await writeCopy(key, cacheType, prepared).catch(
      () => null,
    );
    if (isPage && kv) {
      if (prepared.page) {
        const readyPage = prepared.page;
        later(
          (compressed
            ? Promise.resolve(compressed)
            : compressPage(readyPage)
          ).then((ready) => writeKvPage(kv, key, readyPage, ready, {}, true)),
        );
      } else {
        later(deleteKvPages(kv, [key]));
      }
    }
  }

  async delete(key: string): Promise<void> {
    await this.store.delete(key);
    const kv = currentKv();
    await Promise.all([
      dropCopies([key], Boolean(kv)),
      deleteKvPages(kv, [key]),
    ]);
  }

  /**
   * Removes this location's copies of pages revalidated somewhere else, which
   * also deleted them from KV.
   */
  async dropCopies(keys: string[]): Promise<void> {
    const kv = Boolean(currentKv());
    await Promise.all([
      dropCopies(keys, kv),
      ...(kv ? keys.map((key) => forgetKvWrite(key)) : []),
    ]);
  }
}

/** What the server Worker's entry calls on OpenNext's incremental cache. */
export interface EntrySource {
  entryForLocation(
    key: string,
    fresh: boolean,
  ): Promise<CurrentEntry | EntryAbsence>;
  dropCopies(keys: string[]): Promise<void>;
}

/** R2 (or any store) with a copy of each entry in every Cloudflare location. */
export const withColoCache = (
  store: IncrementalCache,
): IncrementalCache & EntrySource => new ColoCache(store);

// "Stale?" verdicts asked for but not collected yet, per request (a promise
// one request started must never be awaited by another on Workers).
const staleVerdicts = new WeakMap<object, Map<string, Promise<boolean>>>();

/**
 * Two additions to the tag cache:
 *
 * - `revalidatePath` names a page by a tag made of its path. The page was
 *   just invalidated by someone about to look at it: the copy in this
 *   location and the one next to the data (which every location without a
 *   copy is answered from) are dropped at once rather than at their next
 *   recheck.
 * - OpenNext asks "revalidated?" and then "stale?" about the same tags, one
 *   after the other, and each is a round trip to a Durable Object when the
 *   location has no answer cached. The second question is asked alongside
 *   the first, so a page read from R2 waits for one round trip, not two.
 */
export function withColoPurge(inner: NextModeTagCache): NextModeTagCache {
  const writeTags = inner.writeTags.bind(inner);
  inner.writeTags = async (tags) => {
    await writeTags(tags);
    const compiled = activeRouteCache();
    const keys = [
      ...new Set(
        tags
          .map((tag) => (typeof tag === "string" ? tag : tag.tag))
          .filter((tag) => tag.startsWith(`${SOFT_TAG_PREFIX}/`))
          .map((tag) => tag.slice(SOFT_TAG_PREFIX.length))
          .flatMap((path) => {
            const legacy = path === "/" ? "/index" : path;
            const resolved = compiled
              ? (resolveRouteCacheEntry(path, compiled.manifest)?.key ??
                routeAnswerKey(path, compiled))
              : undefined;
            return resolved && resolved !== legacy
              ? [resolved, legacy]
              : [legacy];
          }),
      ),
    ];
    if (keys.length) {
      const kv = currentKv();
      // With a manifest KV holds pages under their scoped keys only: a plain
      // path is not a key there (deleteKvPages leaves out route handlers').
      // Without one the plain path is the page's key.
      const kvKeys = compiled
        ? keys.filter((key) => key.startsWith("/route-cache/"))
        : keys;
      await Promise.all([
        dropCopies(keys, Boolean(kv)),
        dropCopiesAtTheServer(keys),
        deleteKvPages(kv, kvKeys),
      ]);
    }
  };

  const hasBeenRevalidated = inner.hasBeenRevalidated.bind(inner);
  const isStale = inner.isStale?.bind(inner);
  if (isStale) {
    const verdictKey = (tags: string[], lastModified?: number) =>
      `${lastModified ?? ""}|${tags.join(",")}`;
    const verdicts = () => {
      const request = requestContext().ctx;
      let held = staleVerdicts.get(request);
      if (!held) staleVerdicts.set(request, (held = new Map()));
      return held;
    };
    inner.hasBeenRevalidated = (tags, lastModified) => {
      if (tags.length && lastModified !== undefined) {
        const verdict = isStale(tags, lastModified);
        verdict.catch(() => undefined);
        verdicts().set(verdictKey(tags, lastModified), verdict);
      }
      return timed("tags", () => hasBeenRevalidated(tags, lastModified));
    };
    inner.isStale = (tags, lastModified) => {
      const held = verdicts();
      const key = verdictKey(tags, lastModified);
      const verdict = held.get(key);
      if (!verdict) return isStale(tags, lastModified);
      held.delete(key);
      return verdict;
    };
  }
  return inner;
}

// Revalidations this isolate already asked for (by deduplication id).
const queued = new Map<string, number>();
const QUEUED_FOR_MS = 60_000;

/**
 * A page past its lifetime is answered at once and re-rendered through the
 * queue (a Durable Object). Asking it is a round trip the visitor should not
 * wait for, and until the new render reaches this location every hit would
 * ask again: send after the response, once a minute per page and isolate.
 */
export function withBackgroundSend(inner: Queue): Queue {
  return {
    name: inner.name,
    send: async (message) => {
      const id = message.MessageDeduplicationId;
      const now = Date.now();
      if ((queued.get(id) ?? 0) > now - QUEUED_FOR_MS) return;
      if (queued.size > 500) queued.clear();
      queued.set(id, now);
      later(inner.send(message));
    },
  };
}

// ---------------------------------------------------------------------------
// The short way to a cached page. Most requests the site gets are for the
// HTML of a page this location already holds, and OpenNext's routing layer is
// a long way round to it: it is 0.3 MB of script with its Durable Objects and
// containers, and a new isolate of a Worker that size takes about 70 ms
// longer to answer than a warm one (a third of the hits on a cached page are
// a new isolate's first request). `answerFromCopy` is the edge Worker's own
// answer for the plain case (cloudflare/edge.ts, 30 KB, which starts as fast
// as it runs), built exactly as OpenNext's cache interceptor builds it;
// anything else is left to the routing layer.

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const ONE_MONTH_SECONDS = 60 * 60 * 24 * 30;
/** A request with this header is always answered by the routing layer. */
export const FULL_PATH_HEADER = "x-gitdiagram-full-path";

export interface EdgePageTarget {
  key: string;
  kind: "html" | "rsc" | "segment";
  segment?: string;
  fallbackRevalidate?: number | false;
}

export interface EdgeCopyOptions {
  routeCache?: RouteCacheManifest | null;
  /** When true, also answer App Router RSC and segment prefetch GETs at the edge. */
  allowRsc?: boolean;
  /** Target computed by `edgePageRequest` (avoids recomputing it). */
  target?: EdgePageTarget;
  /** Called on a cache hit so the edge Worker can record Server-Timing. */
  onTier?: (tier: "colo" | "kv", durationMs: number) => void;
}

function pageTargetFor(
  request: Request,
  url: URL,
  allowRsc: boolean,
  routeCache?: RouteCacheManifest | null,
): EdgePageTarget | null {
  if (request.method !== "GET") return null;
  const headers = request.headers;
  const rsc = headers.get("rsc");
  if (rsc !== null && (!allowRsc || rsc !== "1")) return null;
  // A kept page is its HTML, its full RSC payload and its segments: what a
  // visit, a navigation and a static prefetch get. Runtime prefetch modes
  // ("2" to "4", rendered with the request's cookies) and development
  // refreshes are the routing layer's.
  const prefetch = headers.get("next-router-prefetch");
  if (prefetch !== null && prefetch !== "1") return null;
  if (
    headers.has("next-hmr-refresh") ||
    headers.has("next-action") ||
    headers.has("x-prerender-revalidate") ||
    headers.has(FULL_PATH_HEADER)
  )
    return null;
  const cookie = headers.get("cookie") ?? "";
  if (
    cookie.includes("__prerender_bypass") ||
    cookie.includes("__next_preview_data")
  )
    return null;
  if (
    !/^\/[A-Za-z0-9_.~/-]*$/.test(url.pathname) ||
    url.pathname.includes("//")
  )
    return null;
  const path = url.pathname.replace(/\/$/, "");
  const legacyKey = path === "" ? "/index" : path;
  if (NEVER_PAGES.test(legacyKey)) return null;

  let key = legacyKey;
  let fallbackRevalidate: number | false | undefined;
  const manifest =
    routeCache !== undefined ? routeCache : activeRouteCache()?.manifest;
  if (manifest) {
    const resolved = resolveRouteCacheEntry(url.pathname, manifest);
    if (!resolved) return null;
    key = resolved.key;
    fallbackRevalidate = resolved.revalidate;
  }

  if (rsc === "1") {
    const segment = headers.get(NEXT_SEGMENT_PREFETCH_HEADER);
    if (segment !== null) {
      if (!segment || segment.length > 256) return null;
      return { key, kind: "segment", segment, fallbackRevalidate };
    }
    return { key, kind: "rsc", fallbackRevalidate };
  }
  return { key, kind: "html", fallbackRevalidate };
}

/**
 * The cache key of the page a request asks for when it is the plain case (a
 * GET for a page's HTML at a path with nothing to decode), else null:
 * anything else is the routing layer's to answer.
 */
export function plainPageKey(
  request: Request,
  url: URL,
  routeCache?: RouteCacheManifest | null,
): string | null {
  return pageTargetFor(request, url, false, routeCache)?.key ?? null;
}

/**
 * Resolves a cacheable page GET (HTML, RSC navigation, or segment prefetch) to
 * its exact OpenNext cache key and response kind, or null when the routing
 * layer must handle it.
 */
export function edgePageRequest(
  request: Request,
  url: URL,
  routeCache?: RouteCacheManifest | null,
): EdgePageTarget | null {
  return pageTargetFor(request, url, true, routeCache);
}

type EdgeEnv = ReturnType<RequestContext>["env"] & {
  NEXT_INC_CACHE_R2_PREFIX?: string;
};

/**
 * How long a page may still be served, in seconds, or null when it is past
 * its lifetime (the routing layer then answers and queues its re-render).
 */
function remainingLifetime(
  revalidate: string | null,
  lastModified: number,
): number | null {
  if (revalidate === "false") return ONE_YEAR_SECONDS;
  const age = Math.round((Date.now() - lastModified) / 1000);
  const remaining = Math.max(Number(revalidate) - age, 1);
  return remaining > 1 ? remaining : null;
}

/** A stale page's re-render is asked for this often at most, per isolate. */
const RESTART_HOLD_MS = 10_000;
/** When, after asking, the server is asked for the new render. */
const RESTART_LOOKS_MS = [1_500, 2_500, 4_000, 8_000];
const restarted = new Map<string, number>();

/**
 * Pulls a freshly rendered page entry from the placed server into this edge
 * location's Cache API in the background, so the very next visitor at this
 * location hits locally instead of paying a second origin round trip.
 */
export async function warmCopyFromServer(
  key: string,
  env: EdgeEnv,
  build: string,
  fallbackRevalidate?: number | false,
): Promise<void> {
  const entry = await readFromServer(key, false, env);
  if (!isCurrentEntry(entry)) return;
  const where = {
    prefix: env.NEXT_INC_CACHE_R2_PREFIX ?? "incremental-cache",
    build,
  };
  await writeCopy(
    key,
    "cache",
    prepare(entry.value, entry.lastModified, fallbackRevalidate),
    where,
  );
}

/**
 * The page a GET asks for, from this location's copy, or null when the
 * routing layer must answer: no copy, not a cacheable page request, an error
 * page, or anything unusual about the request.
 *
 * A page past its lifetime is answered stale, as OpenNext's cache interceptor
 * answers it, when the caller gives `restart`: the routing layer's own pass
 * over the request, which queues the re-render. It runs after the response
 * (at most once per RESTART_HOLD_MS per isolate), and the copy is replaced
 * as soon as the server holds the new render. Without `restart`: null.
 */
async function writeReadyFromKv(
  address: string,
  kind: "html" | "rsc" | "segment",
  gzipped: ArrayBuffer,
  meta: KvPageMeta,
): Promise<void> {
  if (isPersonalHeaders(meta.hd)) return;
  const headers: Record<string, string> = {
    "x-opennext-cache": "HIT",
    ...(meta.hd ?? {}),
    vary: VARY_HEADER,
    [READY_LAST_MODIFIED]: String(meta.lm),
    [READY_CHECKED_AT]: String(meta.wa),
    [READY_REVALIDATE]: meta.rv,
    [READY_ENCODING]: "gzip",
    "content-type": "application/octet-stream",
    [READY_CONTENT_TYPE]:
      kind === "html"
        ? "text/html; charset=utf-8"
        : kind === "rsc"
          ? "text/x-component"
          : "application/json",
    "cache-control": `max-age=${KEEP_SECONDS}`,
  };
  if (meta.et) headers.etag = meta.et;
  if (kind === "html" && meta.lk && !("link" in headers)) {
    headers.link = meta.lk;
  }
  const cache = await copies();
  await cache.put(address, new Response(gzipped, { headers }));
}

/**
 * The server has no current entry for a page this location holds: its copy
 * goes. Only a revalidation also removes the page from Workers KV (and
 * leaves a tombstone, so this location never takes the old KV copy back);
 * a page R2 had nothing for, or could not read, keeps its global copy.
 */
function dropAbsentCopy(
  key: string,
  where: Where,
  absence: EntryAbsence,
  kv: KvNamespace | undefined,
): Promise<unknown> {
  if (absence.absent !== "invalidated") return dropCopy(key, where, false);
  return Promise.all([
    dropCopy(key, where, Boolean(kv)),
    deleteKvPages(kv, [key], where),
  ]);
}

function scheduleCopyRefresh(
  key: string,
  dedupeKey: string,
  lastModified: number,
  checkedAt: number,
  sMaxAge: number | null,
  env: EdgeEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  where: Where,
  fallbackRevalidate: number | false | undefined,
  restart?: () => Promise<unknown>,
): void {
  if (sMaxAge === null) {
    if (!restart) return;
    if (!(Date.now() - (restarted.get(dedupeKey) ?? 0) <= RESTART_HOLD_MS)) {
      restarted.set(dedupeKey, Date.now());
      if (restarted.size > 500) restarted.clear();
      ctx.waitUntil(
        (async () => {
          await restart();
          // The re-render is queued: the copy follows it.
          for (const wait of RESTART_LOOKS_MS) {
            await new Promise((resolve) => setTimeout(resolve, wait));
            const entry = await readFromServer(key, true, env);
            if (entry === undefined) return;
            if (!isCurrentEntry(entry)) {
              await dropAbsentCopy(key, where, entry, env.PAGE_CACHE_KV);
              return;
            }
            if (entry.lastModified <= lastModified) continue;
            return writeCopy(
              key,
              "cache",
              prepare(entry.value, entry.lastModified, fallbackRevalidate),
              where,
            );
          }
        })().catch(() => undefined),
      );
    }
  } else if (
    !(Date.now() - checkedAt <= RECHECK_MS) &&
    !rechecking.has(dedupeKey)
  ) {
    rechecking.add(dedupeKey);
    ctx.waitUntil(
      (async () => {
        const entry = await readFromServer(key, true, env);
        // The server could not be asked: the copy stays as it is.
        if (entry === undefined) return;
        if (!isCurrentEntry(entry)) {
          await dropAbsentCopy(key, where, entry, env.PAGE_CACHE_KV);
        } else {
          await writeCopy(
            key,
            "cache",
            prepare(entry.value, entry.lastModified, fallbackRevalidate),
            where,
          );
        }
      })()
        .catch(() => undefined)
        .finally(() => rechecking.delete(dedupeKey)),
    );
  }
}

export async function answerFromCopy(
  request: Request,
  url: URL,
  env: EdgeEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  /** The build whose pages these are (the cache's addresses carry it). */
  build: string,
  restart?: () => Promise<unknown>,
  options: EdgeCopyOptions = {},
): Promise<Response | null> {
  const target =
    options.target ??
    pageTargetFor(request, url, Boolean(options.allowRsc), options.routeCache);
  if (!target) return null;
  const { key, kind, segment, fallbackRevalidate } = target;
  const where = {
    prefix: env.NEXT_INC_CACHE_R2_PREFIX ?? "incremental-cache",
    build,
  };
  const address =
    kind === "html"
      ? readyUrl(key, where)
      : kind === "rsc"
        ? readyRscUrl(key, where)
        : readySegmentsUrl(key, where);
  const dedupeKey = readyUrl(key, where);
  const coloStart = Date.now();
  let held: Response | undefined;
  let purgedAt: number | undefined;
  try {
    held = await (await copies()).match(address);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "edge.colo_cache_read_failed",
        key,
        kind,
        error: error instanceof Error ? error.message : "unknown",
      }),
    );
    held = undefined;
  }
  if (held?.headers.has("set-cookie")) {
    console.error(
      JSON.stringify({ event: "edge.colo_personal_copy_refused", key, kind }),
    );
    void held.body?.cancel();
    return null;
  }
  if (held?.headers.has(READY_PURGED_AT)) {
    const rawPurged = Number(held.headers.get(READY_PURGED_AT));
    if (Number.isFinite(rawPurged)) purgedAt = rawPurged;
    void held.body?.cancel();
    held = undefined;
  }

  // Tier 2: Global Workers KV on a colo Cache API miss.
  if (!held) {
    const kv = env.PAGE_CACHE_KV;
    if (!kv) return null;
    const kvStart = Date.now();
    let kvResult: { value: ArrayBuffer | null; metadata: KvPageMeta | null };
    try {
      const k = await kvPageKey(key, where);
      kvResult = await kv.getWithMetadata<KvPageMeta>(k, {
        type: "arrayBuffer",
        cacheTtl: KV_CACHE_TTL_SECONDS,
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "edge.kv_read_failed",
          key,
          kind,
          error: error instanceof Error ? error.message : "unknown",
        }),
      );
      return null;
    }
    const { value, metadata } = kvResult;
    if (
      !value ||
      !metadata ||
      metadata.v !== 2 ||
      metadata.enc !== "gzip" ||
      typeof metadata.lm !== "number"
    ) {
      return null;
    }
    const gzipped = kvPagePart(value, metadata, kind);
    if (!gzipped) return null;
    const meta =
      kind === "html"
        ? metadata
        : {
            ...metadata,
            et: kind === "rsc" ? metadata.rscEtag : undefined,
            lk: undefined,
          };
    // Never written for one visitor's page; refused all the same, before it
    // is answered or kept in this location.
    if (isPersonalHeaders(meta.hd)) {
      console.error(
        JSON.stringify({ event: "edge.kv_personal_copy_refused", key, kind }),
      );
      return null;
    }
    // If this location just purged this page (e.g. after regeneration),
    // ignore any KV copy from before the purge so the visitor gets a fresh
    // render immediately even before KV delete finishes propagating.
    if (purgedAt !== undefined && meta.lm <= purgedAt) {
      return null;
    }
    const sMaxAge = remainingLifetime(meta.rv, meta.lm);
    if (sMaxAge === null && !restart) return null;

    // Promote into this location's Cache API in the background so subsequent
    // hits stay strictly local.
    ctx.waitUntil(
      writeReadyFromKv(address, kind, gzipped, meta).catch((error: unknown) =>
        console.error(
          JSON.stringify({
            event: "edge.colo_promote_failed",
            key,
            kind,
            error: error instanceof Error ? error.message : "unknown",
          }),
        ),
      ),
    );
    scheduleCopyRefresh(
      key,
      dedupeKey,
      meta.lm,
      meta.wa,
      sMaxAge,
      env,
      ctx,
      where,
      fallbackRevalidate,
      restart,
    );
    options.onTier?.("kv", Date.now() - kvStart);

    const answer = new Headers(meta.hd);
    answer.set(
      "cache-control",
      `s-maxage=${sMaxAge ?? 1}, stale-while-revalidate=${ONE_MONTH_SECONDS}`,
    );
    answer.set("x-opennext-cache", sMaxAge === null ? "STALE" : "HIT");
    answer.set("vary", VARY_HEADER);

    if (kind === "segment") {
      let segMap: Record<string, string> | null = null;
      try {
        segMap = (await new Response(
          gunzipResponseBody(gzipped),
        ).json()) as Record<string, string>;
      } catch {
        segMap = null;
      }
      if (
        !segMap ||
        !segment ||
        !Object.prototype.hasOwnProperty.call(segMap, segment)
      ) {
        return null;
      }
      const segBody = segMap[segment]!;
      answer.set("content-type", "text/x-component");
      answer.set("etag", `"${await md5(segBody)}"`);
      answer.set(NEXT_PRERENDER_HEADER, "1");
      answer.set(NEXT_POSTPONED_HEADER, "2");
      return new Response(segBody, { status: 200, headers: answer });
    }

    answer.set(
      "content-type",
      kind === "html" ? "text/html; charset=utf-8" : "text/x-component",
    );
    if (meta.et) answer.set("etag", meta.et);
    if (kind === "html" && meta.lk && !answer.has("link")) {
      answer.set("link", meta.lk);
    }
    return responseFromGzip(request, gzipped, answer);
  }

  const answer = new Headers(held.headers);
  const lastModified = Number(answer.get(READY_LAST_MODIFIED));
  const checkedAt = Number(answer.get(READY_CHECKED_AT));
  const revalidate = answer.get(READY_REVALIDATE);
  const readyContentType = answer.get(READY_CONTENT_TYPE);
  const isGzipped = answer.get(READY_ENCODING) === "gzip";
  const sMaxAge = remainingLifetime(revalidate, lastModified);
  if (sMaxAge === null && !restart) {
    void held.body?.cancel();
    return null;
  }
  scheduleCopyRefresh(
    key,
    dedupeKey,
    lastModified,
    checkedAt,
    sMaxAge,
    env,
    ctx,
    where,
    fallbackRevalidate,
    restart,
  );
  options.onTier?.("colo", Date.now() - coloStart);

  // Its own notes, and what the Cache API adds to a response it kept.
  for (const name of [
    READY_LAST_MODIFIED,
    READY_CHECKED_AT,
    READY_REVALIDATE,
    READY_CONTENT_TYPE,
    READY_ENCODING,
    READY_PURGED_AT,
    "accept-ranges",
    "age",
    "cf-cache-status",
    "expires",
    "last-modified",
  ])
    answer.delete(name);
  if (readyContentType) answer.set("content-type", readyContentType);
  answer.set(
    "cache-control",
    `s-maxage=${sMaxAge ?? 1}, stale-while-revalidate=${ONE_MONTH_SECONDS}`,
  );
  if (sMaxAge === null) answer.set("x-opennext-cache", "STALE");

  if (kind === "segment") {
    let segMap: Record<string, string> | null = null;
    try {
      const source =
        isGzipped && held.body
          ? new Response(gunzipResponseBody(held.body))
          : held;
      segMap = (await source.json()) as Record<string, string>;
    } catch {
      segMap = null;
    }
    if (
      !segMap ||
      !segment ||
      !Object.prototype.hasOwnProperty.call(segMap, segment)
    ) {
      return null;
    }
    const segBody = segMap[segment]!;
    answer.set("content-type", "text/x-component");
    answer.set("etag", `"${await md5(segBody)}"`);
    answer.set(NEXT_PRERENDER_HEADER, "1");
    answer.set(NEXT_POSTPONED_HEADER, "2");
    return new Response(segBody, { status: 200, headers: answer });
  }

  if (isGzipped && held.body) {
    return responseFromGzip(request, held.body, answer);
  }

  // Legacy uncompressed entry: body goes out as it comes from the cache.
  return new Response(held.body, { status: 200, headers: answer });
}

/**
 * The page a GET asks for, from the entry the server Worker answered an
 * ENTRY_WANTED request with: the entry becomes this location's copy (after
 * the response) and, when it is a matching page still within its lifetime, the
 * answer. Null when the routing layer must answer after all.
 */
export async function answerFromEntry(
  key: string,
  response: Response,
  env: EdgeEnv,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  build: string,
  options: {
    kind?: "html" | "rsc" | "segment";
    segment?: string;
    fallbackRevalidate?: number | false;
  } = {},
): Promise<Response | null> {
  let entry: CurrentEntry | null;
  try {
    entry = await readEntry(response);
  } catch {
    entry = null;
  }
  if (!entry) return null;
  const prepared = prepare(
    entry.value,
    entry.lastModified,
    options.fallbackRevalidate,
  );
  ctx.waitUntil(
    writeCopy(key, "cache", prepared, {
      prefix: env.NEXT_INC_CACHE_R2_PREFIX ?? "incremental-cache",
      build,
    }).catch(() => undefined),
  );
  const { page } = prepared;
  if (!page) return null;
  const sMaxAge = remainingLifetime(page.revalidate, page.lastModified);
  if (sMaxAge === null) return null;
  const kind = options.kind ?? "html";
  if (kind === "segment") {
    if (
      !page.segments ||
      !options.segment ||
      !Object.prototype.hasOwnProperty.call(page.segments, options.segment)
    ) {
      return null;
    }
    const segBody = page.segments[options.segment]!;
    return new Response(segBody, {
      status: 200,
      headers: {
        "cache-control": `s-maxage=${sMaxAge}, stale-while-revalidate=${ONE_MONTH_SECONDS}`,
        "x-opennext-cache": "HIT",
        etag: `"${await md5(segBody)}"`,
        "content-type": "text/x-component",
        ...page.headers,
        vary: VARY_HEADER,
        [NEXT_PRERENDER_HEADER]: "1",
        [NEXT_POSTPONED_HEADER]: "2",
      },
    });
  }
  if (kind === "rsc") {
    if (page.rsc === null) return null;
    return new Response(page.rsc, {
      status: 200,
      headers: {
        "cache-control": `s-maxage=${sMaxAge}, stale-while-revalidate=${ONE_MONTH_SECONDS}`,
        "x-opennext-cache": "HIT",
        etag: `"${await md5(page.rsc)}"`,
        "content-type": "text/x-component",
        ...page.headers,
        vary: VARY_HEADER,
      },
    });
  }
  const htmlHeaders: Record<string, string> = {
    "cache-control": `s-maxage=${sMaxAge}, stale-while-revalidate=${ONE_MONTH_SECONDS}`,
    "x-opennext-cache": "HIT",
    etag: `"${await md5(page.html)}"`,
    "content-type": "text/html; charset=utf-8",
    ...page.headers,
    vary: VARY_HEADER,
  };
  if (page.earlyHintsLink && !("link" in page.headers)) {
    htmlHeaders.link = page.earlyHintsLink;
  }
  return new Response(page.html, {
    status: 200,
    headers: htmlHeaders,
  });
}
