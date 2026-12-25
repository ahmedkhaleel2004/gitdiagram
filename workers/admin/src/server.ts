// GitDiagram's operator dashboard, on the operator's own server
// (vps.ahmedkhaleel.com/gitdiagram/, behind its sign-in). It holds the
// presence socket, admin session, usage history, people index and search
// reports warm in memory, embeds the latest snapshots into the packed HTML so
// every tab has real data at first paint, and streams changes over one SSE link.
//
//   bun src/server.ts        PORT (8797), BASE (/gitdiagram), SITE_ORIGIN,
//                            ADMIN_TOKEN_FILE, STATE_DIR

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, gzip, constants } from "node:zlib";
import { packPayload, type EncodedPayload } from "./payload";

import type { PanelView } from "../../../src/features/admin/ai-panel";
import type { AdminState } from "../../../src/features/admin/types";
import type { VisibilityReport } from "../../../src/features/admin/visibility";
import { Avatars } from "./avatars";
import { movesCounters } from "./events";
import { LiveLink } from "./live";
import { Money, type MoneyView } from "./money";
import { Worker } from "node:worker_threads";
import { directoryPage, type Directory } from "./people-directory";
import { searchView, type SearchView } from "./search";
import { Site, SiteError } from "./site";
import { saveStateFile } from "./state-file";
import { Usage } from "./usage";
import { liveView, stateView } from "./view";

const PORT = Number(process.env.PORT ?? 8797);
const BASE = (process.env.BASE ?? "/gitdiagram").replace(/\/$/, "");
const SITE_ORIGIN = process.env.SITE_ORIGIN ?? "https://gitdiagram.com";
const TOKEN_FILE =
  process.env.ADMIN_TOKEN_FILE ??
  join(homedir(), ".config/gitdiagram/video-admin-token");
const STATE_DIR =
  process.env.STATE_DIR ?? join(homedir(), ".local/state/gitdiagram-admin");
const DEV = process.env.DEV === "1";
// The site's production secrets; only Redis, R2 and Stripe are read from it.
const SECRETS_FILE =
  process.env.SECRETS_FILE ??
  join(homedir(), ".config/gitdiagram/cloudflare/production.env.json");

const WATCHED_POLL_MS = 4_000;
const IDLE_POLL_MS = 60_000;
const LIVE_THROTTLE_MS = 250;
const HISTORY_MS = 24 * 60 * 60_000;
// The page's live visitor sparkline only ever plots the last 3 hours.
const LIVE_HISTORY_SENT_MS = (3 * 60 + 5) * 60_000;
const SAMPLE_MS = 60_000;
const SEARCH_TTL_MS = 5 * 60_000;
// How soon an open page may have unreadable reports asked for again.
const SEARCH_RETRY_MS = 60_000;
const SEARCH_REFRESH_MS = 4 * 60_000;
const MONEY_MS = 10 * 60_000;

const encoder = new TextEncoder();
const site = new Site(SITE_ORIGIN, () =>
  readFileSync(TOKEN_FILE, "utf8").trim(),
);

function encodingOf(request: Request): "br" | "gzip" | "" {
  const offers = (request.headers.get("accept-encoding") ?? "")
    .split(",")
    .map((value) => {
      const [name, weight] = value
        .trim()
        .toLowerCase()
        .split(/\s*;\s*q=/);
      return { name, q: weight === undefined ? 1 : Number(weight) };
    })
    .filter(({ q }) => q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { name } of offers) {
    if (name === "br" || name === "gzip") return name;
  }
  return "";
}

function sendEncoded(
  request: Request,
  payload: EncodedPayload<string | Uint8Array>,
  extraHeaders: Record<string, string> = {},
): Response {
  const enc = encodingOf(request);
  const body =
    enc === "br" ? payload.br : enc === "gzip" ? payload.gz : payload.json;
  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Accept-Encoding",
      ...(enc ? { "Content-Encoding": enc } : {}),
      ...extraHeaders,
    },
  });
}

/** Escapes JSON for safe embedding inside an inline <script> tag. */
function safeInlineJson(json: string): string {
  return json
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// ---- the page (packed once at startup) -------------------------------------

const PUBLIC = join(import.meta.dir, "../public");
const INIT_MARKER = "<!-- dashboard-snapshots -->";

async function template() {
  const workerCode = readFileSync(join(PUBLIC, "people-search.js"), "utf8");
  const source = readFileSync(join(PUBLIC, "index.html"), "utf8")
    .replaceAll("%BASE%", BASE)
    .replace('"__PEOPLE_WORKER_CODE__"', () =>
      JSON.stringify(workerCode).replace(/</g, "\\u003c"),
    );
  if (DEV) return source;
  const css = source.match(/<style>([\s\S]*?)<\/style>/);
  const js = source.match(/<script>([\s\S]*?)<\/script>/);
  if (!css || !js)
    throw new Error("Dashboard template is missing its style or script");
  const result = await Bun.build({
    files: { "./admin.css": css[1]!, "./admin.js": js[1]! },
    entrypoints: ["./admin.css", "./admin.js"],
    minify: true,
    target: "browser",
    format: "iife",
  });
  if (!result.success) throw new Error("Dashboard assets did not build");
  const style = await result.outputs
    .find((o) => o.path.endsWith(".css"))!
    .text();
  const script = await result.outputs
    .find((o) => o.path.endsWith(".js"))!
    .text();
  return source
    .replace(css[0], () => "<style>" + style + "</style>")
    .replace(
      js[0],
      () =>
        "<script>" + script.replace(/<\/script/gi, "<\\/script") + "</script>",
    );
}

const packedTemplate = await template();
if (!packedTemplate.includes(INIT_MARKER))
  throw new Error("Dashboard is missing the snapshot insertion point");
// Revision values increase across service restarts, including for parked tabs.
const startup = Date.now();
let stateRev = startup,
  liveRev = startup,
  moneyRev = startup;
let topsRev = startup,
  searchRev = startup,
  peopleRev = startup;

// ---- state -----------------------------------------------------------------

let state: AdminState | null = null;
let stateError: string | null = null;
let stateAt = 0;
type StoredCore = {
  state: { view: ReturnType<typeof stateView>; at: number };
  money: MoneyView;
  live: ReturnType<typeof currentLive>;
};
const coreFile = join(STATE_DIR, "dashboard-core.json");
let previous: StoredCore | null = null;
try {
  previous = JSON.parse(readFileSync(coreFile, "utf8"));
} catch {}
let polling: Promise<void> | null = null;

async function refreshState(): Promise<void> {
  polling ??= (async () => {
    try {
      state = await site.state();
      stateError = null;
      stateAt = Date.now();
      live.setPresence(state.presence);
    } catch (error) {
      stateError =
        error instanceof Error
          ? error.message
          : "gitdiagram.com did not answer.";
      console.error(
        JSON.stringify({ event: "state_failed", error: stateError }),
      );
    } finally {
      polling = null;
    }
    stateRev++;
    broadcast("state", stateMessage());
  })();
  return polling;
}

function stateMessage() {
  return {
    rev: stateRev,
    view: state ? stateView(state) : (previous?.state.view ?? null),
    error:
      stateError ??
      (!state && previous ? "Refreshing the saved snapshot." : null),
    at: stateAt || previous?.state.at || 0,
  };
}

let soon: ReturnType<typeof setTimeout> | null = null;
function refreshSoon(ms = 1_500) {
  if (soon) return;
  soon = setTimeout(() => {
    soon = null;
    void refreshState();
  }, ms);
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(
    async () => {
      await refreshState();
      schedulePoll();
    },
    clients.size ? WATCHED_POLL_MS : IDLE_POLL_MS,
  );
}

// ---- live ------------------------------------------------------------------

let presenceAt = 0;
const live = new LiveLink(
  (message) => {
    if (message) presenceAt = Date.now();
    if (message?.type === "snapshot") receivedPresence = true;
    if (message?.type === "event" && movesCounters(message.event.kind))
      refreshSoon();
    liveChanged();
  },
  () => refreshSoon(0),
);

let liveTimer: ReturnType<typeof setTimeout> | null = null;
function liveChanged() {
  liveRev++;
  if (liveTimer || !clients.size) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    broadcast("live", liveMessage());
  }, LIVE_THROTTLE_MS);
}

let receivedPresence = false;
function liveMessage() {
  if (!receivedPresence && previous?.live)
    return { ...previous.live, rev: liveRev, status: "connecting" };
  return currentLive();
}
function currentLive() {
  const now = Date.now();
  return {
    rev: liveRev,
    status: live.status,
    sourceAt: presenceAt,
    latency: live.latency,
    protocol: live.site.protocol,
    view: liveView(live.site, state?.controls.priorityPlaces ?? "cities", now),
    history: history.filter(([at]) => at > now - LIVE_HISTORY_SENT_MS),
    now,
  };
}

// People here, once a minute for a day, kept on disk across restarts.
const HISTORY_FILE = join(STATE_DIR, "people.json");
let history: Array<[number, number]> = [];
try {
  history = JSON.parse(readFileSync(HISTORY_FILE, "utf8")) as typeof history;
} catch {
  history = [];
}
function sample() {
  if (live.status !== "live") return;
  const now = Date.now();
  history.push([now, liveView(live.site, "cities", now).people]);
  history = history.filter(([at]) => at > now - HISTORY_MS);
  try {
    saveStateFile(HISTORY_FILE, JSON.stringify(history));
  } catch (error) {
    console.error(
      JSON.stringify({ event: "history_write_failed", error: String(error) }),
    );
  }
}
setInterval(sample, SAMPLE_MS).unref();
// A first point soon after the socket opens, so the line starts at once.
setTimeout(sample, 5_000).unref();

// People drop off two minutes after their last tab goes to the background,
// with no message to say so: redraw now and then while someone watches, and
// keep the page cache fresh even when idle.
setInterval(() => liveChanged(), 10_000).unref();

// ---- search (warm in memory + persisted on disk, refreshed on timer) -------

const SEARCH_CACHE_FILE = join(STATE_DIR, "search-cache.json");
let search: { at: number; view: SearchView } | null = null;
let searchPayload: EncodedPayload | null = null;
let searching: Promise<SearchView> | null = null;

try {
  const cached = JSON.parse(readFileSync(SEARCH_CACHE_FILE, "utf8")) as {
    at?: number;
    view?: SearchView;
  };
  if (cached.view && typeof cached.at === "number") {
    search = { at: cached.at, view: cached.view };
    searchPayload = packPayload(JSON.stringify(cached.view));
  }
} catch {
  // No prior cache on disk yet.
}

/** One of the site's search reports, or null (and why, in the log). */
async function searchReport<T>(path: string): Promise<T | null> {
  try {
    return await site.json<T>(path);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "search_report_failed",
        path,
        error: String(error),
      }),
    );
    return null;
  }
}

/** When the reports were last asked for, whatever came back. */
let searchTriedAt = 0;

async function refreshSearch(): Promise<SearchView> {
  searching ??= (async () => {
    searchTriedAt = Date.now();
    try {
      const [visibility, panel] = await Promise.all([
        searchReport<VisibilityReport>("/api/admin/visibility"),
        searchReport<PanelView>("/api/admin/ai-panel"),
      ]);
      if (!visibility && !panel)
        throw new SiteError("The search reports could not be read.", 503);
      const view = searchView(visibility, panel, search?.view);
      const complete = visibility?.summaries && visibility.agents && panel;
      const now = !complete && search ? search.at : Date.now();
      const nextJson = JSON.stringify(view);
      const changed = searchPayload?.json !== nextJson;
      const news = changed || search?.at !== now;
      search = { at: now, view };
      if (changed || !searchPayload) {
        searchPayload = packPayload(nextJson);
      }
      // A page reads the reports again when told of them, and a read of old
      // ones asks the site again: say nothing when there is nothing new.
      if (news) {
        searchRev++;
        broadcast("search", { v: searchRev });
      }
      try {
        saveStateFile(SEARCH_CACHE_FILE, JSON.stringify({ at: now, view }));
      } catch {}
      return view;
    } finally {
      searching = null;
    }
  })();
  return searching;
}

void refreshSearch().catch((error) =>
  console.error(
    JSON.stringify({ event: "search_failed", error: String(error) }),
  ),
);
setInterval(() => {
  void refreshSearch().catch((error) =>
    console.error(
      JSON.stringify({ event: "search_failed", error: String(error) }),
    ),
  );
}, SEARCH_REFRESH_MS).unref();

// ---- money, usage, people --------------------------------------------------

const secrets = JSON.parse(readFileSync(SECRETS_FILE, "utf8"));

const money = new Money(secrets, STATE_DIR);
let moneyView: MoneyView | null = previous?.money ?? null;
let moneyError: string | null = null;
function moneyMessage() {
  return { rev: moneyRev, view: moneyView, error: moneyError };
}
async function refreshMoney() {
  try {
    moneyView = await money.read();
    moneyError = null;
  } catch (error) {
    moneyError =
      error instanceof Error ? error.message : "Could not add up the costs.";
    console.error(JSON.stringify({ event: "money_failed", error: moneyError }));
  }
  moneyRev++;
  broadcast("money", moneyMessage());
}
void refreshMoney();
setInterval(() => void refreshMoney(), MONEY_MS).unref();

// Usage starts before People so People's synchronous startup index immediately
// sees every stargazer loaded from usage.json.
const usage = new Usage(
  secrets,
  STATE_DIR,
  () =>
    live.status === "live"
      ? liveView(live.site, "cities", Date.now()).people
      : null,
  (version) => broadcast("usage", { v: version }),
  () => {
    topsRev++;
    broadcast("tops", { v: topsRev, lists: usage.allTops() });
  },
  (stars) => peopleWorker.postMessage({ stars, starsAt: Date.now() }),
);
usage.start();

// Who signed in and who installed the GitHub app (the People tab).
const avatars = new Avatars(STATE_DIR);
let people: Directory;
const peopleWorker = new Worker(
  new URL("./people-worker.ts", import.meta.url),
  {
    workerData: {
      secretsFile: SECRETS_FILE,
      stateDir: STATE_DIR,
      stars: usage.stargazers(),
      starsAt: usage.starsReadAt(),
    },
  },
);
const firstPeople = new Promise<void>((resolve, reject) => {
  peopleWorker.once("error", reject);
  peopleWorker.on("message", (directory: Directory) => {
    people = directory;
    const photos = new Set<string>();
    for (const list of Object.values(directory.lists)) {
      const page = JSON.parse(list.first.json) as {
        rows: { avatar?: string; top?: { avatar?: string }[] }[];
      };
      // Cover the first viewport in every sort, including the faces on company rows.
      for (const row of page.rows.slice(0, 16)) {
        for (const person of row.top || [row])
          if (person.avatar) photos.add(person.avatar);
      }
    }
    void avatars.refresh([...photos]);
    peopleRev++;
    broadcast("people", { v: peopleRev });
    resolve();
  });
});
peopleWorker.on("error", (error) => {
  console.error("People worker stopped", error);
  process.exit(1);
});

function usageResponse(request: Request): Response {
  usage.watched();
  const payload = usage.view();
  if (request.headers.get("if-none-match") === payload.etag)
    return new Response(null, {
      status: 304,
      headers: { ETag: payload.etag, "Cache-Control": "private, no-store" },
    });
  return sendEncoded(request, payload, { ETag: payload.etag });
}

// ---- HTML with embedded snapshots (cached per combined revision) -----------

function bootstrapKey(): string {
  return `${stateRev}:${liveRev}:${moneyRev}:${usage.currentVersion()}:${topsRev}:${searchRev}:${peopleRev}:${avatars.version}`;
}

function buildBootstrapTags(): string {
  const rev = {
    s: stateRev,
    l: liveRev,
    m: moneyRev,
    u: usage.currentVersion(),
    t: topsRev,
    q: searchRev,
    p: peopleRev,
  };
  // Put each tab's snapshot in its own application/json script tag so the
  // browser never JS-parses inactive tabs' payloads before first paint, yet
  // every tab has 100% real data ready in memory with zero follow-up requests.
  const core = safeInlineJson(
    JSON.stringify({
      rev,
      state: stateMessage(),
      live: liveMessage(),
      money: moneyMessage(),
      searchAt: search?.at ?? 0,
      faces: avatars.faces,
    }),
  );
  const usageJson = safeInlineJson(usage.view().json);
  const topsJson = safeInlineJson(usage.allTopsPayload().json);
  const searchJson = safeInlineJson(
    searchPayload ? searchPayload.json : "null",
  );
  const peopleJson = safeInlineJson(people.warm.json);
  return (
    `<script id="gd-init" type="application/json">${core}</script>` +
    `<script id="gd-usage" type="application/json">${usageJson}</script>` +
    `<script id="gd-tops" type="application/json">${topsJson}</script>` +
    `<script id="gd-search" type="application/json">${searchJson}</script>` +
    `<script id="gd-people" type="application/json">${peopleJson}</script>`
  );
}

const compressBr = promisify(brotliCompress);
const compressGzip = promisify(gzip);
let page: EncodedPayload;
let packedRevision = "";
let packing = false;
async function preparePage() {
  const key = bootstrapKey();
  if (packing || key === packedRevision) return;
  packing = true;
  try {
    const html = packedTemplate.replace(INIT_MARKER, () =>
      buildBootstrapTags(),
    );
    const [br, gz] = await Promise.all([
      compressBr(html, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }),
      compressGzip(html, { level: 4 }),
    ]);
    page = { json: html, br, gz };
    packedRevision = key;
  } finally {
    packing = false;
  }
}

async function pageResponse(request: Request) {
  const response = DEV
    ? packPayload(
        (await template()).replace(INIT_MARKER, () => buildBootstrapTags()),
      )
    : page;
  return sendEncoded(request, response, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-store, no-transform",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
  });
}

// ---- the event stream --------------------------------------------------------

const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();

function broadcast(event: string, data: unknown) {
  if (!clients.size) return;
  const chunk = encoder.encode(
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
  );
  for (const client of clients) {
    try {
      client.enqueue(chunk);
    } catch {
      clients.delete(client);
    }
  }
}

setInterval(() => {
  if (!clients.size) return;
  usage.watched();
  const ping = encoder.encode(`: ping\n\n`);
  for (const client of clients) {
    try {
      client.enqueue(ping);
    } catch {
      clients.delete(client);
    }
  }
}, 15_000).unref();

function removeClient(c: ReadableStreamDefaultController<Uint8Array>) {
  if (clients.delete(c) && clients.size === 0) schedulePoll();
}

function stream(request: Request, url: URL): Response {
  const qs = url.searchParams;
  const want = (param: string, current: number) => {
    const raw = qs.get(param);
    return raw === null || Number(raw) !== current;
  };
  const behind = (param: string, current: number) => {
    const raw = qs.get(param);
    return raw !== null && current > Number(raw);
  };

  let self: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      self = controller;
      const wasIdle = clients.size === 0;
      clients.add(controller);
      usage.watched();
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      if (want("s", stateRev))
        controller.enqueue(
          encoder.encode(
            `event: state\ndata: ${JSON.stringify(stateMessage())}\n\n`,
          ),
        );
      if (want("l", liveRev))
        controller.enqueue(
          encoder.encode(
            `event: live\ndata: ${JSON.stringify(liveMessage())}\n\n`,
          ),
        );
      if (want("m", moneyRev))
        controller.enqueue(
          encoder.encode(
            `event: money\ndata: ${JSON.stringify(moneyMessage())}\n\n`,
          ),
        );
      if (behind("u", usage.currentVersion()))
        controller.enqueue(
          encoder.encode(
            `event: usage\ndata: ${JSON.stringify({ v: usage.currentVersion() })}\n\n`,
          ),
        );
      if (behind("t", topsRev))
        controller.enqueue(
          encoder.encode(
            `event: tops\ndata: ${JSON.stringify({ v: topsRev, lists: usage.allTops() })}\n\n`,
          ),
        );
      if (behind("q", searchRev))
        controller.enqueue(
          encoder.encode(
            `event: search\ndata: ${JSON.stringify({ v: searchRev })}\n\n`,
          ),
        );
      if (behind("p", peopleRev))
        controller.enqueue(
          encoder.encode(
            `event: people\ndata: ${JSON.stringify({ v: peopleRev })}\n\n`,
          ),
        );
      // Always flush a comment so EventSource fires "open" immediately even
      // when every embedded revision already matches.
      controller.enqueue(encoder.encode(": ok\n\n"));
      if (wasIdle || Date.now() - stateAt > WATCHED_POLL_MS) {
        void refreshState();
        schedulePoll();
      }
    },
    cancel() {
      removeClient(self);
    },
  });
  request.signal.addEventListener("abort", () => removeClient(self));
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "private, no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

// ---- actions ---------------------------------------------------------------

/** Changes come only from this page: same host in the Origin header. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

async function action(request: Request, path: string): Promise<Response> {
  if (!sameOrigin(request))
    return json({ error: "Change things from this page." }, 403);
  const body = await request.json().catch(() => undefined);
  try {
    let response: Response;
    switch (path) {
      case "controls":
        response = await site.forward("/api/admin/controls", body);
        break;
      case "reset":
        response = await site.forward("/api/admin/reset", body);
        break;
      case "claude-credit":
        response = await site.forward("/api/admin/claude-credit", body);
        break;
      case "operator": {
        const ticket = await site.json<{ ticket: string }>(
          "/api/admin/session/ticket",
          { method: "POST", body: "{}" },
        );
        return json({
          url: `${SITE_ORIGIN}/api/admin/session/claim?ticket=${encodeURIComponent(ticket.ticket)}`,
        });
      }
      case "sign-out-everywhere":
        response = await site.forward(
          "/api/admin/session?everywhere=1",
          undefined,
          "DELETE",
        );
        break;
      default:
        return json({ error: "Not found." }, 404);
    }
    void refreshState();
    return response;
  } catch (error) {
    const status = error instanceof SiteError ? error.status : 502;
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "gitdiagram.com did not answer.",
      },
      status >= 400 ? status : 502,
    );
  }
}

// ---- routes ----------------------------------------------------------------

// Prepare a complete representation before accepting connections. Updates
// replace it atomically; HTML reads never compress or wait for a refresh.
function saveCore() {
  if (!state || !moneyView || !receivedPresence || live.status !== "live")
    return;
  try {
    saveStateFile(
      coreFile,
      JSON.stringify({
        state: { view: stateView(state), at: stateAt },
        money: moneyView,
        live: currentLive(),
      }),
    );
  } catch (error) {
    console.error("Could not save dashboard snapshot", error);
  }
}
setInterval(saveCore, 60_000).unref();
void refreshState().then(schedulePoll);
await firstPeople;
await preparePage();
setInterval(() => void preparePage().catch(console.error), 250).unref();

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === BASE) return Response.redirect(`${BASE}/`, 308);
    if (path === `${BASE}/` && request.method === "GET")
      return pageResponse(request);
    // Windows draws no flag emoji (just the two letters): the page loads this
    // font (Twemoji's flags, MIT) only where flags don't draw by themselves.
    // Public, non-private asset: long immutable cache lifetime.
    if (path === `${BASE}/flags.woff2` && request.method === "GET")
      return new Response(Bun.file(join(PUBLIC, "flags.woff2")), {
        headers: {
          "Content-Type": "font/woff2",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    if (path === `${BASE}/api/core` && request.method === "GET") {
      const tab = url.searchParams.get("tab");
      return json({
        state: stateMessage(),
        ...(tab === "live" ? { live: liveMessage() } : {}),
        ...(tab === "live" || tab === "money" ? { money: moneyMessage() } : {}),
      });
    }
    if (path === `${BASE}/api/stream` && request.method === "GET")
      return stream(request, url);
    if (path === `${BASE}/api/search` && request.method === "GET") {
      if (
        !search ||
        url.searchParams.has("fresh") ||
        (Date.now() - search.at >= SEARCH_TTL_MS &&
          Date.now() - searchTriedAt >= SEARCH_RETRY_MS)
      ) {
        void refreshSearch().catch(() => undefined);
      }
      return searchPayload
        ? sendEncoded(request, searchPayload, {
            "X-Snapshot-At": String(search!.at),
            "X-Revision": String(searchRev),
          })
        : json({ error: "Reading the search reports." }, 503);
    }
    if (path === `${BASE}/api/usage` && request.method === "GET")
      return usageResponse(request);
    if (path === `${BASE}/api/usage/tops` && request.method === "GET") {
      usage.watched();
      return sendEncoded(request, usage.allTopsPayload(), {
        "X-Revision": String(topsRev),
      });
    }
    if (path === `${BASE}/api/usage/top` && request.method === "GET") {
      try {
        const from = Number(url.searchParams.get("from"));
        const to = Number(url.searchParams.get("to"));
        const range = url.searchParams.get("r") ?? "today";
        const span = from && to ? { from, to } : undefined;
        const cached = usage.cachedTop(range, span);
        // Unseen custom spans need PostHog's distinct visitor counts. Return
        // immediately and let the page pick up the result when ready.
        void usage.top(range, span).catch(() => undefined);
        return cached ? json(cached) : json({ pending: true }, 202);
      } catch (error) {
        return json(
          {
            error:
              error instanceof Error
                ? error.message
                : "Could not read the lists.",
          },
          502,
        );
      }
    }
    if (path === `${BASE}/people-search.js` && request.method === "GET")
      return new Response(Bun.file(join(PUBLIC, "people-search.js")), {
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Type": "text/javascript",
        },
      });
    if (path === `${BASE}/api/people/directory` && request.method === "GET") {
      const view =
        url.searchParams.get("view") === "stars" ? "stars" : "people";
      return sendEncoded(request, people.archives[view]!, {
        "X-Revision": String(peopleRev),
      });
    }
    if (path === `${BASE}/api/people/warm` && request.method === "GET")
      return sendEncoded(request, people.warm, {
        "X-Revision": String(peopleRev),
      });
    if (path === `${BASE}/api/people` && request.method === "GET") {
      try {
        const q = url.searchParams;
        const params = {
          view: q.get("view") ?? "people",
          sort: q.get("sort") ?? "followers",
          q: q.get("q") ?? "",
          offset: Number(q.get("offset") ?? 0),
          limit: Number(q.get("limit") ?? 60),
        };
        const result = directoryPage(people, params);
        if (typeof result !== "string") return sendEncoded(request, result);
        return new Response(result, {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "private, no-store",
          },
        });
      } catch (error) {
        return json(
          {
            error:
              error instanceof Error ? error.message : "Could not read people.",
          },
          502,
        );
      }
    }
    if (path.startsWith(`${BASE}/api/`) && request.method === "POST")
      return action(request, path.slice(`${BASE}/api/`.length));
    return new Response("Not found", { status: 404 });
  },
});

console.info(JSON.stringify({ event: "listening", port: PORT, base: BASE }));
