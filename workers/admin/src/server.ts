// GitDiagram's operator dashboard, on the operator's own server
// (vps.ahmedkhaleel.com/gitdiagram/, behind its sign-in). It holds the
// presence socket and the admin session itself and streams what the page
// draws over one event stream, so the page is a thin, fast renderer.
//
//   bun src/server.ts        PORT (8797), BASE (/gitdiagram), SITE_ORIGIN,
//                            ADMIN_TOKEN_FILE, STATE_DIR

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { PanelView } from "../../../src/features/admin/ai-panel";
import type { AdminState } from "../../../src/features/admin/types";
import type { VisibilityReport } from "../../../src/features/admin/visibility";
import { movesCounters } from "./events";
import { LiveLink } from "./live";
import { Money, type MoneyView } from "./money";
import { searchView, type SearchView } from "./search";
import { Site, SiteError } from "./site";
import { People } from "./people";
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
const SAMPLE_MS = 60_000;
const SEARCH_TTL_MS = 5 * 60_000;
const MONEY_MS = 10 * 60_000;

const site = new Site(SITE_ORIGIN, () =>
  readFileSync(TOKEN_FILE, "utf8").trim(),
);

// ---- the page --------------------------------------------------------------

const PUBLIC = join(import.meta.dir, "../public");
let page: { html: Uint8Array; gz: Uint8Array; etag: string } | null = null;
function loadPage() {
  if (page && !DEV) return page;
  const html = new TextEncoder().encode(
    readFileSync(join(PUBLIC, "index.html"), "utf8").replaceAll("%BASE%", BASE),
  );
  page = {
    html,
    gz: Bun.gzipSync(html),
    etag: `"${Bun.hash(html).toString(36)}"`,
  };
  return page;
}

// ---- state -----------------------------------------------------------------

let state: AdminState | null = null;
let stateError: string | null = null;
let stateAt = 0;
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
    broadcast("state", stateMessage());
  })();
  return polling;
}

function stateMessage() {
  return {
    view: state ? stateView(state) : null,
    error: stateError,
    at: stateAt,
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

const live = new LiveLink(
  (message) => {
    if (message?.type === "event" && movesCounters(message.event.kind))
      refreshSoon();
    liveChanged();
  },
  () => refreshSoon(0),
);

let liveTimer: ReturnType<typeof setTimeout> | null = null;
function liveChanged() {
  if (liveTimer || !clients.size) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    broadcast("live", liveMessage());
  }, LIVE_THROTTLE_MS);
}

function liveMessage() {
  const now = Date.now();
  return {
    status: live.status,
    latency: live.latency,
    protocol: live.site.protocol,
    view: liveView(live.site, state?.controls.priorityPlaces ?? "cities", now),
    history: history.filter(([at]) => at > now - HISTORY_MS),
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
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(HISTORY_FILE, JSON.stringify(history));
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
// with no message to say so: redraw now and then while someone watches.
setInterval(() => liveChanged(), 10_000).unref();

// ---- search ----------------------------------------------------------------

let search: { at: number; view: SearchView } | null = null;
let searching: Promise<SearchView> | null = null;
async function readSearch(fresh: boolean): Promise<SearchView> {
  if (!fresh && search && Date.now() - search.at < SEARCH_TTL_MS)
    return search.view;
  searching ??= (async () => {
    try {
      const [visibility, panel] = await Promise.all([
        site.json<VisibilityReport>("/api/admin/visibility").catch(() => null),
        site.json<PanelView>("/api/admin/ai-panel").catch(() => null),
      ]);
      if (!visibility && !panel)
        throw new SiteError("The search reports could not be read.", 503);
      const view = searchView(visibility, panel);
      search = { at: Date.now(), view };
      return view;
    } finally {
      searching = null;
    }
  })();
  return searching;
}

// ---- money -----------------------------------------------------------------

// Who signed in and who installed the GitHub app (the Usage tab's People card).
const people = new People(
  JSON.parse(readFileSync(SECRETS_FILE, "utf8")) as ConstructorParameters<
    typeof People
  >[0],
  STATE_DIR,
  () => usage.stargazers(),
);

const money = new Money(
  JSON.parse(readFileSync(SECRETS_FILE, "utf8")) as ConstructorParameters<
    typeof Money
  >[0],
  STATE_DIR,
);
let moneyView: MoneyView | null = null;
let moneyError: string | null = null;
async function refreshMoney() {
  try {
    moneyView = await money.read();
    moneyError = null;
  } catch (error) {
    moneyError =
      error instanceof Error ? error.message : "Could not add up the costs.";
    console.error(JSON.stringify({ event: "money_failed", error: moneyError }));
  }
  broadcast("money", { view: moneyView, error: moneyError });
}
void refreshMoney();
setInterval(() => void refreshMoney(), MONEY_MS).unref();

// ---- usage over time ---------------------------------------------------------

const usage = new Usage(
  JSON.parse(readFileSync(SECRETS_FILE, "utf8")) as ConstructorParameters<
    typeof Usage
  >[0],
  STATE_DIR,
  () =>
    live.status === "live"
      ? liveView(live.site, "cities", Date.now()).people
      : null,
  (version) => broadcast("usage", { v: version }),
);
usage.start();
void people.read().catch(() => undefined);

function usageResponse(request: Request): Response {
  usage.watched();
  const { json: body, gz, etag } = usage.view();
  if (request.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers: { ETag: etag } });
  const zipped = /\bgzip\b/.test(request.headers.get("accept-encoding") ?? "");
  return new Response(zipped ? gz : body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      ETag: etag,
      ...(zipped ? { "Content-Encoding": "gzip" } : {}),
    },
  });
}

// ---- the event stream --------------------------------------------------------

const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const encoder = new TextEncoder();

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
  const ping = encoder.encode(`: ping\n\n`);
  for (const client of clients) {
    try {
      client.enqueue(ping);
    } catch {
      clients.delete(client);
    }
  }
}, 15_000).unref();

function stream(request: Request): Response {
  let self: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      self = controller;
      const wasIdle = clients.size === 0;
      clients.add(controller);
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      controller.enqueue(
        encoder.encode(
          `event: state\ndata: ${JSON.stringify(stateMessage())}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `event: live\ndata: ${JSON.stringify(liveMessage())}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `event: money\ndata: ${JSON.stringify({ view: moneyView, error: moneyError })}\n\n`,
        ),
      );
      if (wasIdle || Date.now() - stateAt > WATCHED_POLL_MS) {
        void refreshState();
        schedulePoll();
      }
    },
    cancel() {
      clients.delete(self);
    },
  });
  request.signal.addEventListener("abort", () => clients.delete(self));
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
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
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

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

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === BASE) return Response.redirect(`${BASE}/`, 308);
    if (path === `${BASE}/` && request.method === "GET") {
      const { html, gz, etag } = loadPage();
      if (request.headers.get("if-none-match") === etag)
        return new Response(null, { status: 304, headers: { ETag: etag } });
      const zipped = /\bgzip\b/.test(
        request.headers.get("accept-encoding") ?? "",
      );
      return new Response(zipped ? gz : html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          ETag: etag,
          ...(zipped ? { "Content-Encoding": "gzip" } : {}),
          "X-Robots-Tag": "noindex, nofollow",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
    // Windows draws no flag emoji (just the two letters): the page loads this
    // font (Twemoji's flags, MIT) only where flags don't draw by themselves.
    if (path === `${BASE}/flags.woff2` && request.method === "GET")
      return new Response(Bun.file(join(PUBLIC, "flags.woff2")), {
        headers: {
          "Content-Type": "font/woff2",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    if (path === `${BASE}/api/stream` && request.method === "GET")
      return stream(request);
    if (path === `${BASE}/api/search` && request.method === "GET") {
      try {
        return json(await readSearch(url.searchParams.has("fresh")));
      } catch (error) {
        return json(
          {
            error:
              error instanceof Error
                ? error.message
                : "Could not read the reports.",
          },
          502,
        );
      }
    }
    if (path === `${BASE}/api/usage` && request.method === "GET")
      return usageResponse(request);
    if (path === `${BASE}/api/people` && request.method === "GET") {
      try {
        const q = url.searchParams;
        return json(
          await people.page({
            view: q.get("view") ?? "people",
            sort: q.get("sort") ?? "followers",
            q: q.get("q") ?? "",
            offset: Number(q.get("offset") ?? 0),
            limit: Number(q.get("limit") ?? 60),
          }),
        );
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
    if (path === `${BASE}/api/usage/top` && request.method === "GET") {
      try {
        const from = Number(url.searchParams.get("from"));
        const to = Number(url.searchParams.get("to"));
        return json(
          await usage.top(
            url.searchParams.get("r") ?? "today",
            from && to ? { from, to } : undefined,
          ),
        );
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
    if (path.startsWith(`${BASE}/api/`) && request.method === "POST")
      return action(request, path.slice(`${BASE}/api/`.length));
    return new Response("Not found", { status: 404 });
  },
});

void refreshState().then(schedulePoll);
console.info(JSON.stringify({ event: "listening", port: PORT, base: BASE }));
