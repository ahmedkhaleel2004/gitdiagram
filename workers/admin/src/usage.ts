// Usage over time for the dashboard's Usage tab: every core number, from
// GitDiagram's first day to this minute, kept on this server so the page can
// switch between any range and bar size without asking anyone.
//
// Where each number comes from:
//   PostHog (the site's analytics; the operator's own town left out): visitors
//     (people, counted once per bar), page views, diagrams made, diagram views,
//     videos watched, shares, GitHub sign-ins, ad views, ad clicks.
//   Redis: videos made (the video index, each video's creation time) and MCP
//     tool calls (one counter a UTC day; this server notes the hour each new
//     call arrives in from the first time it runs).
//   Stripe: money in (every paid charge, less refunds: videos and sponsors),
//     plus sponsor money paid outside Stripe (off-stripe.ts, kept by hand).
//   GitHub: stars on the repository, each with the time it was given.
//
// Hours are UTC hours (seconds since 1970); days, weeks (from Monday) and
// months are Toronto's, the operator's clock. Counts add up across bars;
// visitors don't (one person in two hours is one visitor), so visitors are
// counted for each bar size on its own.

import {
  readHashSnapshot,
  type HashSnapshot,
} from "../../../src/server/storage/hash-snapshot";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packPayload } from "./payload";
import { saveStateFile } from "./state-file";

import { S3Client } from "bun";

import { OFF_STRIPE } from "./off-stripe";

export const TZ = "America/Toronto";
const HOUR = 3_600;
const DAY = 86_400;
/** PostHog's first events. */
export const FIRST_DAY = "2024-12-01";
const FIRST_SEC = Date.UTC(2024, 11, 1, 5) / 1000;
/** Hours of detail the page is sent: 90 days, the hour now and a spare day for a clock change. */
const HOURS_SENT = 91 * 24;
/** How long after a failed read of the history it is tried again. */
const HISTORY_RETRY_MS = 10 * 60_000;
const NOT_ME = `ifNull(properties.$geoip_city_name, '') != 'Ancaster'`;

/** PostHog event -> the number it adds to. */
const EVENTS: Record<string, Metric> = {
  $pageview: "pageviews",
  diagram_generated: "diagrams",
  diagram_viewed: "views",
  video_started: "watched",
  diagram_shared: "shares",
  video_shared: "shares",
  github_connect_completed: "signins",
  sponsor_impression: "adviews",
  sponsor_click: "adclicks",
  video_finished: "finished",
  diagram_broke: "failed",
  diagram_private: "private",
};
/** Events read, and each row's name: a video played to the end is its own. */
const EVENT_LIST = [...Object.keys(EVENTS), "video_progress", "diagram_failed"]
  .map((e) => `'${e}'`)
  .join(", ");
/**
 * A diagram that failed on GitDiagram's side: not a repo that doesn't exist,
 * a cancel, an empty repo or one the visitor can't open, or a rate limit.
 */
const NOT_OURS = `'REPOSITORY_NOT_FOUND', 'GENERATION_CANCELLED', 'REPOSITORY_EMPTY', 'GITHUB_TOKEN_INVALID', 'GITHUB_ACCESS_DENIED', 'RATE_LIMITED'`;
const NAME = `multiIf(
  event = 'video_progress', if(toFloat(ifNull(properties.percent, 0)) >= 100, 'video_finished', ''),
  event = 'diagram_failed', if(ifNull(properties.error_code, '') in (${NOT_OURS}), '', 'diagram_broke'),
  event)`;
/** Each row's name; a diagram of a private repo also counts once more as "diagram_private". */
const EV = `arrayJoin(if(event = 'diagram_generated' and ifNull(toString(properties.is_private), '') in ('true', '1'), ['diagram_generated', 'diagram_private'], [${NAME}]))`;

export const METRICS = [
  "visitors",
  "pageviews",
  "diagrams",
  "views",
  "videos",
  "watched",
  "finished",
  "failed",
  "private",
  "mcp",
  "shares",
  "stars",
  "signins",
  "adviews",
  "adclicks",
  "revenue",
  "sponsorRevenue",
] as const;
export type Metric = (typeof METRICS)[number];
const ADDITIVE = METRICS.filter((m) => m !== "visitors");
/** Numbers PostHog counts (so its gaps are theirs). */
const FROM_POSTHOG = new Set<Metric>(["visitors", ...Object.values(EVENTS)]);
/** Numbers read as lists of moments, not PostHog counts. */
const MOMENTS = new Set<Metric>([
  "videos",
  "stars",
  "mcp",
  "revenue",
  "sponsorRevenue",
]);

type Secrets = {
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_PUBLIC_BUCKET?: string;
  POSTHOG_PERSONAL_API_KEY?: string;
  UPSTASH_REDIS_REST_URL: string;
  UPSTASH_REDIS_REST_TOKEN: string;
  STRIPE_SECRET_KEY?: string;
};

// ---- Toronto's calendar ------------------------------------------------------

const dateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const hourFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hour: "numeric",
  hourCycle: "h23",
});
const dayOfHour = new Map<number, string>();
/** Toronto's date (YYYY-MM-DD) at a moment, in seconds. */
export function torontoDate(sec: number): string {
  const hour = sec - (sec % HOUR);
  let date = dayOfHour.get(hour);
  if (!date) {
    date = dateFmt.format(new Date(hour * 1000));
    dayOfHour.set(hour, date);
  }
  return date;
}
/** When a Toronto date began, in seconds. */
export function torontoMidnight(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  for (const offset of [5, 4, 6, 3]) {
    const sec = Date.UTC(y, m - 1, d, offset) / 1000;
    if (
      dateFmt.format(new Date(sec * 1000)) === date &&
      Number(hourFmt.format(new Date(sec * 1000))) === 0
    )
      return sec;
  }
  return Date.UTC(y, m - 1, d, 5) / 1000;
}
export function addDays(date: string, days: number): string {
  const t = Date.parse(date + "T12:00:00Z") + days * DAY * 1000;
  return new Date(t).toISOString().slice(0, 10);
}
/** The Monday a date's week began on. */
export function weekOf(date: string): string {
  const dow = new Date(date + "T12:00:00Z").getUTCDay();
  return addDays(date, -((dow + 6) % 7));
}
export const monthOf = (date: string) => date.slice(0, 8) + "01";
const utcDate = (sec: number) =>
  new Date(sec * 1000).toISOString().slice(0, 10);

// ---- what is kept --------------------------------------------------------------

interface Stored {
  v: 5;
  /** Hours PostHog has been read up to (exclusive), in seconds. */
  backfilled: number;
  /** Visitor days, weeks and months still to be read again, from this date. */
  calendarFrom?: string;
  /** metric -> hour -> count, for the PostHog counts. */
  hours: Partial<Record<Metric, Record<string, number>>>;
  /** Visitors once per hour, day, week and month. */
  uniq: {
    h: Record<string, number>;
    d: Record<string, number>;
    w: Record<string, number>;
    m: Record<string, number>;
  };
  /** Public diagrams by the Toronto day each was last made, from the browse index. */
  saved?: { days: Record<string, number>; total: number; at: number };
  /** People who made a diagram / played a video, per range. */
  acted?: Record<string, [number, number]>;
  /** People in a range's first partial week or month: { from: date, n }. */
  partials?: Record<string, { from: string; n: number }>;
  /** The last lists for each range, for the same reason. */
  tops?: Record<string, { at: number; view: TopView }>;
  /** The last visitor counts for each range, so a restart or a slow PostHog shows the last good one. */
  presets?: Partial<Presets>;
  /** MCP calls a UTC day, kept here because Redis forgets them after 120 days. */
  mcpDays: Record<string, number>;
  /** MCP sessions by app and calls by tool, each UTC day. */
  mcpApps: Record<string, Record<string, number>>;
  mcpTools: Record<string, Record<string, number>>;
  /** MCP calls noted by the minute since this server began watching. */
  mcp: {
    since: number;
    min: Record<string, number>;
    last: [string, number] | null;
  };
  /** login -> when the star was given (seconds). */
  stars: Record<string, number>;
  starsFull: number;
  /** charge id -> [created, net cents, sponsor 1 / video 0]. */
  charges: Record<string, [number, number, 0 | 1]>;
  /** Stripe's whole history has been read, to its first charge. */
  chargesFull?: boolean;
}

const empty = (): Stored => ({
  v: 5,
  backfilled: FIRST_SEC,
  hours: {},
  uniq: { h: {}, d: {}, w: {}, m: {} },
  mcp: { since: 0, min: {}, last: null },
  mcpDays: {},
  mcpApps: {},
  mcpTools: {},
  stars: {},
  starsFull: 0,
  charges: {},
});

type Pair = [number, number | null];
const LONG_RANGES = ["d14", "d30", "d90", "y1", "all"] as const;
const RANGES = ["h1", "today", "h24", "d7", ...LONG_RANGES] as const;
type Presets = Record<(typeof RANGES)[number], Pair>;

export interface TopView {
  range: string;
  at: number;
  /** Counted from one person in ten, scaled up. */
  sampled: boolean;
  /** Lists that could not be read just now (shown from their last answer, if any). */
  stale: string[];
  countries: Array<[string, number]> | null;
  repos: Array<[string, number]> | null;
  sources: Array<[string, number]> | null;
  videos: Array<[string, number]> | null;
  /** Different people in a picked span. */
  people?: number | null;
  devices: Array<[string, number]>;
  /** MCP sessions by app (directory and uptime checkers as one), and calls by tool. */
  agents: Array<[string, number]>;
  tools: Array<[string, number]>;
  agentDays: string;
}

// ---- the store -------------------------------------------------------------------

export class Usage {
  private s: Stored;
  private readonly file: string;
  private minutes = new Map<string, Map<number, number>>();
  private minuteUniq = new Map<number, number>();
  private presets: Partial<Presets> = {};
  /** Exact PostHog counts for the short ranges, read with the visitors. */
  private exact: Partial<
    Record<
      keyof Presets,
      {
        at: number;
        sums: Partial<Record<Metric, Pair>>;
        median?: number | null;
      }
    >
  > = {};
  private videos: number[] = [];
  private errors: Record<string, string> = {};
  /** When each source was last read without an error (ms). */
  private readAt: Record<string, number> = {};
  private watchedAt = 0;
  private payload: {
    json: string;
    gz: Uint8Array;
    br: Uint8Array;
    etag: string;
  } | null = null;
  private topsPayload: {
    json: string;
    gz: Uint8Array;
    br: Uint8Array;
  } | null = null;
  private version = Date.now();
  private tops = new Map<string, { at: number; view: TopView }>();
  private topping = new Map<string, Promise<TopView>>();
  private backfilling: Promise<void> | null = null;
  /** The history was read once, or failed: from then on live reads never wait for it. */
  private historyTried = false;
  private timers: Record<string, number> = {};

  constructor(
    private readonly secrets: Secrets,
    stateDir: string,
    private readonly here: () => number | null,
    private readonly changed: (version: number) => void,
    private readonly onTopsChanged: () => void = () => {},
    private readonly onStars: (
      stars: Record<string, number>,
    ) => void = () => {},
  ) {
    this.file = join(stateDir, "usage.json");
    try {
      const read = JSON.parse(readFileSync(this.file, "utf8")) as Stored;
      // Older files lack a count added since: read PostHog's history again.
      if ([2, 3, 4].includes(read.v as number))
        Object.assign(read, { v: 5, backfilled: FIRST_SEC });
      this.s = read.v === 5 ? read : empty();
      this.s.mcpDays ??= {};
      this.s.mcpApps ??= {};
      this.s.mcpTools ??= {};
    } catch {
      this.s = empty();
    }
    this.presets = this.s.presets ??= {};
    this.addOffStripe();
    this.s.acted ??= {};
    this.s.partials ??= {};
    // Lists kept from before a restart answer at once; preserve their timestamps
    // so long ranges don't stampede PostHog immediately on startup.
    for (const [k, v] of Object.entries(this.s.tops ?? {}))
      this.tops.set(k, { at: v.at || 0, view: v.view });
    this.rebuildTopsPayload(false);
  }

  /** Current usage snapshot version. */
  currentVersion(): number {
    return this.version;
  }

  /** All warm preset-range top lists in one map (pure in-memory read). */
  allTops(): Record<string, TopView> {
    const out: Record<string, TopView> = {};
    for (const r of RANGES) {
      const entry = this.tops.get(r);
      if (entry) out[r] = entry.view;
    }
    return out;
  }

  /** Pre-serialized and pre-compressed map of all warm preset top lists. */
  allTopsPayload(): { json: string; gz: Uint8Array; br: Uint8Array } {
    if (!this.topsPayload) this.rebuildTopsPayload(false);
    return this.topsPayload!;
  }

  private rebuildTopsPayload(notify: boolean) {
    const json = JSON.stringify(this.allTops());
    if (this.topsPayload?.json === json) return;
    this.topsPayload = packPayload(json);
    if (notify) this.onTopsChanged();
  }

  /** Starts the reading: the long history once, then a steady beat. */
  start() {
    this.readHistory();
    this.tick();
    setInterval(() => this.tick(), 5_000).unref();
  }

  /**
   * Reads the history, trying again until it is whole. The live numbers go on
   * meanwhile, so its error has a name of its own: a good live read clears
   * "posthog".
   */
  private readHistory() {
    const source = "posthog history";
    this.backfilling = this.backfill()
      .then(() => {
        delete this.errors[source];
      })
      .catch((error: unknown) => {
        this.fail(source, error);
        setTimeout(() => this.readHistory(), HISTORY_RETRY_MS).unref();
      })
      .finally(() => {
        this.backfilling = null;
        this.historyTried = true;
        // What waited for the history runs now.
        this.timers = {};
        this.rebuild();
      });
  }

  /** The page is looking: read PostHog every 30 s for the next minute and a half. */
  watched() {
    const wasIdle = Date.now() - this.watchedAt > 90_000;
    this.watchedAt = Date.now();
    if (wasIdle) this.timers.fast = 0;
  }

  // ---- the beat ----------------------------------------------------------------

  /** Reads still going: a slow one is not started twice, and holds up no other. */
  private running = new Set<string>();
  /** Something was read since the page's numbers were last put together. */
  private unshown = false;
  private tick() {
    // Once a beat for all that ended since the last one.
    if (this.unshown) {
      this.unshown = false;
      this.rebuild();
      this.save();
    }
    const now = Date.now();
    const watched = now - this.watchedAt < 90_000;
    const due = (name: string, ms: number) => {
      if (this.running.has(name) || now - (this.timers[name] ?? 0) < ms)
        return false;
      this.timers[name] = now;
      return true;
    };
    const read = (name: string, jobs: Array<Promise<void>>) => {
      this.running.add(name);
      void Promise.all(jobs).then(() => {
        this.running.delete(name);
        this.unshown = true;
      });
    };
    // The wide PostHog reads wait for the history. The live one only waits
    // for the first try: a later one can take minutes while PostHog struggles.
    const history = this.backfilling !== null;
    if (
      (!history || this.historyTried) &&
      due("fast", watched ? 30_000 : 5 * 60_000)
    )
      read("fast", [this.guard("posthog", () => this.readRecent())]);
    if (due("mcp", 30_000))
      read("mcp", [this.guard("mcp", () => this.readMcp())]);
    // Keep every preset warm. All of the underlying queries share the
    // existing two-slot PostHog queue, including custom chart selections.
    if (!history)
      for (const r of RANGES) {
        const long = r === "d90" || r === "y1" || r === "all";
        if (due("top_" + r, long ? 10 * 60_000 : watched ? 60_000 : 3 * 60_000))
          void this.top(r).catch(() => undefined);
      }
    if (due("slow", 5 * 60_000))
      read("slow", [
        ...(history ? [] : [this.guard("posthog", () => this.readLate())]),
        this.guard("videos", () => this.readVideos()),
        this.guard("stripe", () => this.readStripe()),
      ]);
    if (due("long", 10 * 60_000))
      read("long", [
        ...(history
          ? []
          : [this.guard("posthog", () => this.readLongPresets())]),
        this.guard("stars", () => this.readStars()),
      ]);
    if (due("saved", 6 * 60 * 60_000))
      read("saved", [this.guard("saved diagrams", () => this.readSaved())]);
  }

  private async guard(source: string, job: () => Promise<void>) {
    try {
      await job();
      delete this.errors[source];
      this.readAt[source] = Date.now();
    } catch (error) {
      this.fail(source, error);
    }
  }

  private fail(source: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    this.errors[source] = message;
    console.error(
      JSON.stringify({ event: "usage_failed", source, error: message }),
    );
  }

  private saveAt = 0;
  private save(force = false) {
    if (!force && Date.now() - this.saveAt < 60_000) return;
    this.saveAt = Date.now();
    this.s.tops = Object.fromEntries(
      [...this.tops.entries()].filter(([k]) => !k.includes("-")),
    );
    try {
      saveStateFile(this.file, JSON.stringify(this.s));
    } catch (error) {
      console.error(
        JSON.stringify({ event: "usage_write_failed", error: String(error) }),
      );
    }
  }

  // ---- PostHog -----------------------------------------------------------------

  /**
   * PostHog runs only a few queries at once per project: two at a time from
   * here, and a refused one is asked again when PostHog says it can be.
   */
  private phRunning = 0;
  private phWaiting: Array<() => void> = [];
  private async hogql<T extends unknown[]>(
    query: string,
    timeoutMs = 30_000,
  ): Promise<T[]> {
    if (this.phRunning >= 2)
      await new Promise<void>((resolve) => this.phWaiting.push(resolve));
    this.phRunning++;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.hogqlOnce<T>(query, timeoutMs);
        } catch (error) {
          const busy =
            error instanceof Error && error.message.startsWith("PostHog 429");
          if (!busy || attempt >= 3) throw error;
          await new Promise((r) => setTimeout(r, 5_000 * (attempt + 1)));
        }
      }
    } finally {
      this.phRunning--;
      this.phWaiting.shift()?.();
    }
  }

  private async hogqlOnce<T extends unknown[]>(
    query: string,
    timeoutMs: number,
  ): Promise<T[]> {
    const key = this.secrets.POSTHOG_PERSONAL_API_KEY;
    if (!key) throw new Error("No PostHog key.");
    const response = await fetch(
      "https://us.posthog.com/api/projects/113380/query/",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        // PostHog caches an answer by the query's text: always read afresh.
        body: JSON.stringify({
          query: { kind: "HogQLQuery", query },
          refresh: "force_blocking",
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    const body = (await response.json().catch(() => ({}))) as {
      results?: T[];
      error?: string;
      detail?: string;
    };
    if (!response.ok || !body.results)
      throw new Error(
        `PostHog ${response.status}: ${body.detail ?? body.error ?? "no answer"}`,
      );
    return body.results;
  }

  private setHour(metric: Metric, hour: number, n: number) {
    const map = (this.s.hours[metric] ??= {});
    if (n) map[hour] = n;
    else delete map[hour];
  }

  /** Counts per hour over [from, to), replacing what was kept. */
  private async readHours(from: number, to: number) {
    const rows = await this.hogql<[number, string, number]>(
      `select toUnixTimestamp(toStartOfHour(timestamp)) h, ${EV} ev, count()
       from events
       where timestamp >= fromUnixTimestamp(${from}) and timestamp < fromUnixTimestamp(${to})
         and event in (${EVENT_LIST}) and ${NOT_ME}
       group by h, ev limit 100000`,
      90_000,
    );
    const got = new Map<string, number>();
    for (const [h, event, n] of rows) {
      const metric = EVENTS[event];
      if (!metric) continue;
      const key = `${metric}:${h}`;
      got.set(key, (got.get(key) ?? 0) + n);
    }
    const metrics = [...new Set(Object.values(EVENTS))];
    for (let h = from; h < to; h += HOUR)
      for (const m of metrics) this.setHour(m, h, got.get(`${m}:${h}`) ?? 0);
  }

  private async readUniqHours(from: number, to: number) {
    const rows = await this.hogql<[number, number]>(
      `select toUnixTimestamp(toStartOfHour(timestamp)) h, uniq(distinct_id)
       from events
       where event = '$pageview' and timestamp >= fromUnixTimestamp(${from}) and timestamp < fromUnixTimestamp(${to}) and ${NOT_ME}
       group by h limit 100000`,
      90_000,
    );
    for (let h = from; h < to; h += HOUR) delete this.s.uniq.h[h];
    for (const [h, n] of rows) this.s.uniq.h[h] = n;
  }

  /** Visitors per Toronto day, week and month, from a day on. */
  private async readUniqCalendar(fromDate: string) {
    const from = torontoMidnight(fromDate);
    const local = `toTimeZone(timestamp, '${TZ}')`;
    const read = (bucket: string) =>
      this.hogql<[string, number]>(
        `select toString(${bucket}) b, uniq(distinct_id)
         from events
         where event = '$pageview' and timestamp >= fromUnixTimestamp(${from}) and ${NOT_ME}
         group by b limit 100000`,
        120_000,
      );
    const [d, w, m] = await Promise.all([
      read(`toDate(${local})`),
      read(`toStartOfWeek(${local}, 1)`),
      read(`toStartOfMonth(${local})`),
    ]);
    for (const [b, n] of d) this.s.uniq.d[b.slice(0, 10)] = n;
    // A week or month that began before `from` is only partly read: skip it
    // unless the read covers it whole.
    for (const [b, n] of w)
      if (b.slice(0, 10) >= fromDate || fromDate <= FIRST_DAY)
        this.s.uniq.w[b.slice(0, 10)] = n;
    for (const [b, n] of m)
      if (b.slice(0, 10) >= fromDate || fromDate <= FIRST_DAY)
        this.s.uniq.m[b.slice(0, 10)] = n;
  }

  /** The whole history, once (and the hours missed while this server was off). */
  private async backfill() {
    const now = Math.floor(Date.now() / 1000);
    const top = now - (now % HOUR) - 3 * HOUR;
    let from = this.s.backfilled;
    if (from < top)
      this.s.calendarFrom ??=
        from <= FIRST_SEC ? FIRST_DAY : addDays(torontoDate(from), -40);
    if (!this.s.calendarFrom) return;
    console.info(
      JSON.stringify({
        event: "usage_backfill",
        from,
        hours: (top - from) / HOUR,
      }),
    );
    const STEP = 21 * DAY;
    while (from < top) {
      const to = Math.min(from + STEP, top);
      await Promise.all([
        this.readHours(from, to),
        this.readUniqHours(from, to),
      ]);
      from = to;
      this.s.backfilled = from;
      this.save(true);
    }
    await this.readUniqCalendar(this.s.calendarFrom);
    delete this.s.calendarFrom;
    this.save(true);
    console.info(JSON.stringify({ event: "usage_backfilled" }));
  }

  /** Every 30 s while watched: the last three hours by the minute, and who is here. */
  private async readRecent() {
    const now = Math.floor(Date.now() / 1000);
    const hour = now - (now % HOUR);
    const from = hour - 2 * HOUR;
    const [counts, uniqMin, uniqHour] = await Promise.all([
      this.hogql<[number, string, number]>(
        `select toUnixTimestamp(toStartOfMinute(timestamp)) m, ${EV} ev, count()
         from events
         where timestamp >= fromUnixTimestamp(${from}) and event in (${EVENT_LIST}) and ${NOT_ME}
         group by m, ev limit 100000`,
      ),
      this.hogql<[number, number]>(
        `select toUnixTimestamp(toStartOfMinute(timestamp)) m, uniq(distinct_id)
         from events
         where event = '$pageview' and timestamp >= fromUnixTimestamp(${now - 7_260}) and ${NOT_ME}
         group by m limit 100000`,
      ),
      this.hogql<[number, number]>(
        `select toUnixTimestamp(toStartOfHour(timestamp)) h, uniq(distinct_id)
         from events
         where event = '$pageview' and timestamp >= fromUnixTimestamp(${from}) and ${NOT_ME}
         group by h limit 100000`,
      ),
      this.presetQuery(["h1", "today", "h24", "d7"], now, true),
    ]);
    // Minutes: kept for the last hour view.
    this.minutes = new Map();
    const hours = new Map<string, number>();
    for (const [m, event, n] of counts) {
      const metric = EVENTS[event];
      if (!metric) continue;
      const map =
        this.minutes.get(metric) ??
        this.minutes.set(metric, new Map()).get(metric)!;
      map.set(m, (map.get(m) ?? 0) + n);
      const key = `${metric}:${m - (m % HOUR)}`;
      hours.set(key, (hours.get(key) ?? 0) + n);
    }
    for (const m of new Set(Object.values(EVENTS)))
      for (let h = from; h <= hour; h += HOUR)
        this.setHour(m, h, hours.get(`${m}:${h}`) ?? 0);
    this.minuteUniq = new Map(uniqMin);
    for (const [h, n] of uniqHour) this.s.uniq.h[h] = n;
    if (this.presets.today)
      this.s.uniq.d[torontoDate(now)] = this.presets.today[0];
  }

  /** Every 5 minutes: the last day again (late events), and this week and month. */
  private async readLate() {
    const now = Math.floor(Date.now() / 1000);
    const hour = now - (now % HOUR);
    await Promise.all([
      this.readHours(hour - 30 * HOUR, hour - 2 * HOUR),
      this.readUniqHours(hour - 30 * HOUR, hour - 2 * HOUR),
      this.readUniqCalendar(monthOf(addDays(torontoDate(now), -35))),
    ]);
  }

  private async readLongPresets() {
    // One range at a time: together they can pass PostHog's time limit.
    for (const r of LONG_RANGES)
      await this.presetQuery([r], Math.floor(Date.now() / 1000));
    await this.readActedLong();
    await this.readPartials();
  }

  /** People who made a diagram or played a video, over the long ranges (a year and more: one in ten, scaled). */
  private async readActedLong() {
    const now = Math.floor(Date.now() / 1000);
    for (const r of LONG_RANGES) {
      const w = rangeWindow(r, now)!;
      const sample = r === "y1" || r === "all" ? 10 : 1;
      const [row] = await this.hogql<[number, number]>(
        `select uniqIf(distinct_id, event = 'diagram_generated'), uniqIf(distinct_id, event = 'video_started')
         from events${sample > 1 ? ` sample 1/${sample}` : ""}
         where event in ('diagram_generated', 'video_started') and timestamp >= fromUnixTimestamp(${w.from}) and ${NOT_ME}`,
        120_000,
      );
      if (row) this.s.acted![r] = [row[0] * sample, row[1] * sample];
    }
  }

  /**
   * People in the first week (14, 30 or 90 days) or month (a year) where the range
   * starts partway through it: that bar counts only the days in the range.
   */
  private async readPartials() {
    const now = Math.floor(Date.now() / 1000);
    const today = torontoDate(now);
    const cuts: Array<[string, string, string]> = [];
    for (const days of [14, 30, 90]) {
      const first = addDays(today, 1 - days);
      const monday = weekOf(first);
      if (monday !== first) cuts.push([`d${days}`, first, addDays(monday, 7)]);
    }
    const y1 = addDays(today, -364);
    if (monthOf(y1) !== y1) {
      const next = new Date(y1 + "T12:00:00Z");
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      cuts.push(["y1", y1, next.toISOString().slice(0, 10)]);
    }
    for (const [r, from, to] of cuts) {
      const [row] = await this.hogql<[number]>(
        `select uniq(distinct_id) from events where event = '$pageview'
         and timestamp >= fromUnixTimestamp(${torontoMidnight(from)}) and timestamp < fromUnixTimestamp(${torontoMidnight(to)}) and ${NOT_ME}`,
        120_000,
      );
      if (row) this.s.partials![r] = { from, n: row[0] };
    }
  }

  /**
   * Visitors over each range and the same stretch of the period before it;
   * with `counts`, every PostHog count too, exactly (the short ranges: a
   * year of raw events is too much to read every 30 s).
   */
  private async presetQuery(
    ranges: Array<keyof Presets>,
    now: number,
    counts = false,
  ) {
    const parts: string[] = [];
    let earliest = now;
    const windows = ranges.map((r) => rangeWindow(r, now)!);
    const names = counts ? Object.keys(EVENTS) : [];
    for (const w of windows) {
      const spans: Array<[number, number] | null> = [
        [w.from, now + 60],
        w.prevFrom !== null && w.prevTo !== null
          ? [w.prevFrom, w.prevTo]
          : null,
      ];
      for (const span of spans) {
        const inSpan = span
          ? `timestamp >= fromUnixTimestamp(${span[0]}) and timestamp < fromUnixTimestamp(${span[1]})`
          : "0";
        parts.push(`uniqIf(distinct_id, event = '$pageview' and ${inSpan})`);
        for (const name of names)
          parts.push(`countIf(ev = '${name}' and ${inSpan})`);
        if (counts)
          parts.push(
            `quantileIf(0.5)(dur, ev = 'diagram_generated' and dur > 0 and ${inSpan})`,
            `uniqIf(distinct_id, ev = 'diagram_generated' and ${inSpan})`,
            `uniqIf(distinct_id, ev = 'video_started' and ${inSpan})`,
          );
        if (span) earliest = Math.min(earliest, span[0]);
      }
    }
    // Counts need each row's name (a video played to the end is its own);
    // visitors alone read the table directly, which is far quicker.
    const [row] = await this.hogql<number[]>(
      counts
        ? `select ${parts.join(", ")} from (
             select distinct_id, event, timestamp, ${EV} ev, toFloat(ifNull(properties.duration_ms, 0)) dur from events
             where event in (${EVENT_LIST}) and timestamp >= fromUnixTimestamp(${earliest}) and ${NOT_ME})`
        : `select ${parts.join(", ")} from events
           where event = '$pageview' and timestamp >= fromUnixTimestamp(${earliest}) and ${NOT_ME}`,
      120_000,
    );
    if (!row) return;
    const per = 1 + names.length + (counts ? 3 : 0);
    ranges.forEach((r, i) => {
      const w = windows[i]!;
      const at = (span: number, j: number) => row[(2 * i + span) * per + j]!;
      const hasPrev = w.prevFrom !== null;
      this.presets[r] = [at(0, 0), hasPrev ? at(1, 0) : null];
      if (!counts) return;
      const exact: Partial<Record<Metric, Pair>> = {};
      names.forEach((name, j) => {
        const metric = EVENTS[name]!;
        const was = exact[metric] ?? [0, hasPrev ? 0 : null];
        exact[metric] = [
          was[0] + at(0, j + 1),
          hasPrev ? (was[1] ?? 0) + at(1, j + 1) : null,
        ];
      });
      const median = at(0, names.length + 1);
      this.exact[r] = {
        at: now,
        sums: exact,
        median:
          Number.isFinite(median) && median > 0 ? Math.round(median) : null,
      };
      this.s.acted![r] = [at(0, names.length + 2), at(0, names.length + 3)];
    });
  }

  /** A count over [a, b) from what is kept: whole hours, and a share of a cut one. */
  private windowSum(
    metric: Metric,
    a: number,
    b: number,
    now: number,
  ): number | null {
    if (metric === "mcp") {
      // The minute record once it covers the span (and for the last hour,
      // what it has); before that, the UTC days the span touches.
      const kept = Math.floor(Date.now() / 1000) - 91 * DAY;
      if (
        this.s.mcp.since &&
        ((this.s.mcp.since <= a && a >= kept) ||
          (this.s.mcp.since < b && b - a <= HOUR + 120))
      ) {
        let n = 0;
        for (const [m, c] of Object.entries(this.s.mcp.min))
          if (Number(m) >= a && Number(m) < b) n += c;
        return n;
      }
      // Before this server noted the minutes: the UTC days the span touches.
      let n = 0,
        any = false;
      for (let d = utcDate(a); d <= utcDate(b - 1); d = addDays(d, 1)) {
        const v = this.s.mcpDays[d];
        if (v !== undefined) {
          n += v;
          any = true;
        }
      }
      return any ? n : null;
    }
    if (metric === "videos")
      return this.videos.filter((t) => t >= a && t < b).length;
    if (metric === "stars") {
      let n = 0;
      for (const t of Object.values(this.s.stars)) if (t >= a && t < b) n++;
      return n;
    }
    if (metric === "revenue" || metric === "sponsorRevenue") {
      let n = 0;
      for (const [t, cents, sponsor] of Object.values(this.s.charges))
        if (t >= a && t < b && (metric === "revenue" || sponsor)) n += cents;
      return n;
    }
    let early = 0;
    if (metric === "diagrams" && this.s.saved) {
      const tracked = this.trackedSince();
      const last = torontoDate(b - 1);
      for (let d = torontoDate(a); d <= last && d < tracked; d = addDays(d, 1))
        early += this.s.saved.days[d] ?? 0;
    }
    const hours = this.s.hours[metric] ?? {};
    const hourNow = now - (now % HOUR);
    let n = 0;
    for (let h = a - (a % HOUR); h < b; h += HOUR) {
      const v = hours[h];
      if (!v) continue;
      // The hour now is counted whole: it holds only what has happened.
      const lo = Math.max(a, h),
        hi = h === hourNow ? h + HOUR : Math.min(b, h + HOUR);
      n += (v * (hi - lo)) / HOUR;
    }
    return Math.round(n) + early;
  }

  // ---- Redis -------------------------------------------------------------------

  private snapshot?: HashSnapshot;

  private async redis<T>(command: unknown[]): Promise<T> {
    const response = await fetch(this.secrets.UPSTASH_REDIS_REST_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.secrets.UPSTASH_REDIS_REST_TOKEN}`,
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json()) as { result?: T; error?: string };
    if (!response.ok || body.error)
      throw new Error(body.error ?? `Redis ${response.status}`);
    return body.result as T;
  }

  private async readVideos() {
    this.snapshot = await readHashSnapshot(
      this.redis.bind(this),
      "video:v1:index",
      this.snapshot,
    );
    const times: number[] = [];
    for (const value of Object.values(this.snapshot.rows)) {
      try {
        const at = Date.parse(
          (JSON.parse(value) as { createdAt?: string }).createdAt ?? "",
        );
        if (at > 0) times.push(Math.floor(at / 1000));
      } catch {
        // A malformed entry: not counted.
      }
    }
    this.videos = times.sort((a, b) => a - b);
  }

  private mcpHistoryDay?: string;

  /** MCP calls: the daily counters, and the minute each new call showed up in. */
  private async readMcp() {
    const now = Math.floor(Date.now() / 1000);
    // Only today's counters change. Reconcile the full history at startup
    // and on the first successful poll after each UTC midnight.
    const length = this.mcpHistoryDay === utcDate(now) ? 1 : 120;
    const days = Array.from({ length }, (_, i) => utcDate(now - i * DAY));
    const result = await this.redis<string[][]>([
      "EVAL",
      `local out = {}
for i = 1, #KEYS do out[i] = redis.call("HGETALL", KEYS[i]) end
return out`,
      days.length,
      ...days.map((d) => `mcp:v1:calls:${d}`),
    ]);
    const totals: Record<string, number> = {};
    days.forEach((date, i) => {
      const flat = result[i] ?? [];
      let calls = 0;
      const apps: Record<string, number> = {};
      const tools: Record<string, number> = {};
      for (let j = 0; j + 1 < flat.length; j += 2) {
        const [kind, name = ""] = flat[j]!.split(/:(.*)/s);
        const n = Number(flat[j + 1]) || 0;
        if (kind === "tool") {
          calls += n;
          tools[name] = n;
        } else if (kind === "client") apps[name] = n;
      }
      if (!flat.length) return;
      totals[date] = calls;
      // The day's busiest 60 apps: enough for any top list.
      this.s.mcpApps[date] = Object.fromEntries(
        Object.entries(apps)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 60),
      );
      this.s.mcpTools[date] = tools;
    });
    Object.assign(this.s.mcpDays, totals);
    // The minute record: what today's counter grew by since the last read.
    const today = days[0]!;
    const count = totals[today] ?? 0;
    const minute = now - (now % 60);
    const last = this.s.mcp.last;
    if (!this.s.mcp.since) this.s.mcp.since = minute + 60;
    else if (last && last[0] === today && count > last[1])
      this.s.mcp.min[minute] = (this.s.mcp.min[minute] ?? 0) + count - last[1];
    else if (last && last[0] !== today && count > 0)
      this.s.mcp.min[minute] = (this.s.mcp.min[minute] ?? 0) + count;
    this.s.mcp.last = [today, count];
    this.mcpHistoryDay = today;
    const keep = now - 92 * DAY;
    for (const m of Object.keys(this.s.mcp.min))
      if (Number(m) < keep) delete this.s.mcp.min[m];
  }

  // ---- Stripe and GitHub ---------------------------------------------------------

  /** Sponsor money paid outside Stripe, at noon Toronto on the day it landed. */
  private addOffStripe() {
    for (const p of OFF_STRIPE)
      this.s.charges[`off:${p.id}`] = [
        torontoMidnight(p.date) + 12 * HOUR,
        Math.round(p.usd * 100),
        1,
      ];
  }

  private async readStripe() {
    const key = this.secrets.STRIPE_SECRET_KEY;
    if (!key) throw new Error("No Stripe key.");
    // Everything once; then the last 40 days again (new charges and refunds).
    const since = this.s.chargesFull
      ? Math.floor(Date.now() / 1000) - 40 * DAY
      : 0;
    let after: string | null = null;
    for (let page = 0; page < 50; page++) {
      const query = new URLSearchParams({ limit: "100" });
      if (since) query.set("created[gte]", String(since));
      if (after) query.set("starting_after", after);
      const response = await fetch(
        `https://api.stripe.com/v1/charges?${query}`,
        {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20_000),
        },
      );
      const body = (await response.json()) as {
        data?: Array<{
          id: string;
          paid: boolean;
          status: string;
          amount: number;
          amount_refunded: number;
          created: number;
          currency: string;
          description: string | null;
        }>;
        has_more?: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !body.data)
        throw new Error(body.error?.message ?? `Stripe ${response.status}`);
      for (const c of body.data) {
        if (!c.paid || c.status !== "succeeded" || c.currency !== "usd") {
          delete this.s.charges[c.id];
          continue;
        }
        const sponsor = /video/i.test(c.description ?? "") ? 0 : 1;
        this.s.charges[c.id] = [
          c.created,
          c.amount - c.amount_refunded,
          sponsor,
        ];
      }
      if (!body.has_more || !body.data.length) break;
      after = body.data[body.data.length - 1]!.id;
    }
    this.s.chargesFull = true;
  }

  private ghToken: string | null = null;
  private async github<T>(path: string): Promise<{ body: T; ok: boolean }> {
    if (!this.ghToken) {
      const out = Bun.spawnSync(["gh", "auth", "token"]);
      this.ghToken = out.stdout.toString().trim() || null;
    }
    const response = await fetch(`https://api.github.com${path}`, {
      headers: {
        Accept: "application/vnd.github.star+json",
        "User-Agent": "gitdiagram-dashboard",
        ...(this.ghToken ? { Authorization: `Bearer ${this.ghToken}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401) this.ghToken = null;
    return { body: (await response.json()) as T, ok: response.ok };
  }

  /** Every star with its time: all of them once a day, the newest every 10 minutes. */
  /**
   * Diagrams before PostHog counted them (Sep 29, 2026): every public diagram
   * in the browse index, on the Toronto day it was last made. A repo made
   * again counts once, on its latest day, so these days run a little low.
   */
  private async readSaved() {
    const {
      R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY,
      R2_PUBLIC_BUCKET,
    } = this.secrets;
    if (
      !R2_ACCOUNT_ID ||
      !R2_ACCESS_KEY_ID ||
      !R2_SECRET_ACCESS_KEY ||
      !R2_PUBLIC_BUCKET
    )
      throw new Error("No R2 keys.");
    const r2 = new S3Client({
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      bucket: R2_PUBLIC_BUCKET,
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    });
    const read = async (key: string): Promise<unknown> => {
      const bytes = new Uint8Array(await r2.file(key).arrayBuffer());
      let text: string;
      try {
        text = new TextDecoder().decode(Bun.gunzipSync(bytes));
      } catch {
        text = new TextDecoder().decode(bytes); // served already unzipped
      }
      return JSON.parse(text);
    };
    const manifest = (await read(
      "public/v3/_meta/browse-index-manifest.json.gz",
    )) as {
      snapshotKey?: string;
    };
    if (!manifest.snapshotKey)
      throw new Error("The browse index has no snapshot.");
    const snapshot = (await read(manifest.snapshotKey)) as
      | Array<{ lastSuccessfulAt?: string }>
      | { entries?: Array<{ lastSuccessfulAt?: string }> };
    const entries = Array.isArray(snapshot)
      ? snapshot
      : (snapshot.entries ?? []);
    const days: Record<string, number> = {};
    for (const e of entries) {
      const at = Date.parse(e.lastSuccessfulAt ?? "");
      if (!(at > 0)) continue;
      const d = torontoDate(Math.floor(at / 1000));
      days[d] = (days[d] ?? 0) + 1;
    }
    this.s.saved = { days, total: entries.length, at: Date.now() };
  }

  private async readStars() {
    const repo = await this.github<{ stargazers_count?: number }>(
      "/repos/ahmedkhaleel2004/gitdiagram",
    );
    const count = repo.body.stargazers_count;
    if (!repo.ok || typeof count !== "number")
      throw new Error("GitHub did not say the star count.");
    const pages = Math.ceil(count / 100);
    const full = Date.now() - this.s.starsFull > DAY * 1000;
    const wanted = full
      ? Array.from({ length: pages }, (_, i) => i + 1)
      : [pages - 1, pages].filter((p) => p >= 1);
    const fresh: Record<string, number> = {};
    for (let i = 0; i < wanted.length; i += 8) {
      const read = await Promise.all(
        wanted
          .slice(i, i + 8)
          .map((page) =>
            this.github<
              Array<{ starred_at: string; user: { login: string } | null }>
            >(
              `/repos/ahmedkhaleel2004/gitdiagram/stargazers?per_page=100&page=${page}`,
            ),
          ),
      );
      for (const { body, ok } of read) {
        if (!ok || !Array.isArray(body))
          throw new Error("GitHub did not list the stars.");
        for (const star of body)
          if (star.user)
            fresh[star.user.login] = Math.floor(
              Date.parse(star.starred_at) / 1000,
            );
      }
    }
    if (full) {
      this.s.stars = fresh;
      this.s.starsFull = Date.now();
    } else Object.assign(this.s.stars, fresh);
    this.onStars(this.s.stars);
  }

  // ---- what the page gets ------------------------------------------------------

  /** metric -> hour -> count, for the sources read as lists of moments. */
  private momentHours(): Partial<Record<Metric, Map<number, number>>> {
    const out: Partial<Record<Metric, Map<number, number>>> = {};
    const add = (metric: Metric, sec: number, n = 1) => {
      const map = (out[metric] ??= new Map());
      const h = sec - (sec % HOUR);
      map.set(h, (map.get(h) ?? 0) + n);
    };
    for (const t of this.videos) add("videos", t);
    for (const t of Object.values(this.s.stars)) add("stars", t);
    for (const [t, cents, sponsor] of Object.values(this.s.charges)) {
      add("revenue", t, cents);
      if (sponsor) add("sponsorRevenue", t, cents);
    }
    for (const [m, n] of Object.entries(this.s.mcp.min))
      add("mcp", Number(m), n);
    return out;
  }

  /** The first day PostHog counted diagrams made. */
  private trackedSince(): string {
    let first = Infinity;
    for (const k of Object.keys(this.s.hours.diagrams ?? {}))
      first = Math.min(first, Number(k));
    return first === Infinity ? FIRST_DAY : torontoDate(first);
  }

  /** When each number's record begins (a Toronto date). */
  private since(): Record<Metric, string> {
    const firstKey = (map: Record<string, number> | undefined) => {
      let first = Infinity;
      for (const k of Object.keys(map ?? {}))
        first = Math.min(first, Number(k));
      return first === Infinity ? null : torontoDate(first);
    };
    const mcpFirst = Object.keys(this.s.mcpDays).sort()[0];
    return {
      // PostHog went in on Dec 23, 2024: its first page view starts the record.
      visitors: firstKey(this.s.hours.pageviews) ?? FIRST_DAY,
      pageviews: firstKey(this.s.hours.pageviews) ?? FIRST_DAY,
      // Saved diagrams carry the record back before PostHog counted them.
      diagrams: (() => {
        const tracked = this.trackedSince();
        const first = Object.keys(this.s.saved?.days ?? {}).sort()[0];
        return first && first < tracked ? first : tracked;
      })(),
      views: firstKey(this.s.hours.views) ?? FIRST_DAY,
      videos: this.videos[0] ? torontoDate(this.videos[0]) : FIRST_DAY,
      watched: firstKey(this.s.hours.watched) ?? FIRST_DAY,
      finished: firstKey(this.s.hours.finished) ?? FIRST_DAY,
      failed: this.trackedSince(),
      private: this.trackedSince(),
      mcp: mcpFirst ?? torontoDate(Math.floor(Date.now() / 1000)),
      shares: firstKey(this.s.hours.shares) ?? FIRST_DAY,
      stars: (() => {
        const first = Math.min(...Object.values(this.s.stars));
        return Number.isFinite(first) ? torontoDate(first) : FIRST_DAY;
      })(),
      signins: firstKey(this.s.hours.signins) ?? FIRST_DAY,
      adviews: firstKey(this.s.hours.adviews) ?? FIRST_DAY,
      adclicks: firstKey(this.s.hours.adclicks) ?? FIRST_DAY,
      revenue: (() => {
        const first = Math.min(
          ...Object.values(this.s.charges).map((c) => c[0]),
        );
        return Number.isFinite(first) ? torontoDate(first) : FIRST_DAY;
      })(),
      sponsorRevenue: FIRST_DAY,
    };
  }

  private rebuild() {
    const nowSec = Math.floor(Date.now() / 1000);
    const hourNow = nowSec - (nowSec % HOUR);
    const hourStart = hourNow - (HOURS_SENT - 1) * HOUR;
    const today = torontoDate(nowSec);
    const moments = this.momentHours();
    const since = this.since();
    const mcpHourSince = this.s.mcp.since
      ? this.s.mcp.since - (this.s.mcp.since % HOUR) + HOUR
      : Infinity;

    const valueAt = (metric: Metric, h: number): number => {
      if (MOMENTS.has(metric)) return moments[metric]?.get(h) ?? 0;
      return this.s.hours[metric]?.[h] ?? 0;
    };

    // Hours: the last 91 days.
    const hours: Record<string, Array<number | null>> = {};
    for (const metric of METRICS) {
      const list: Array<number | null> = [];
      for (let h = hourStart; h <= hourNow; h += HOUR) {
        if (metric === "visitors") list.push(this.s.uniq.h[h] ?? 0);
        else if (metric === "mcp" && h < mcpHourSince) list.push(null);
        else list.push(valueAt(metric, h));
      }
      hours[metric] = list;
    }

    // Days: from the first day to today, Toronto days.
    const dayIndex = new Map<string, number>();
    const dates: string[] = [];
    for (let d = FIRST_DAY; d <= today; d = addDays(d, 1)) {
      dayIndex.set(d, dates.length);
      dates.push(d);
    }
    const days: Record<string, Array<number | null>> = {};
    for (const metric of ADDITIVE) {
      const list = new Array<number>(dates.length).fill(0);
      if (metric !== "mcp") {
        const source: Iterable<[number, number]> = MOMENTS.has(metric)
          ? (moments[metric] ?? new Map<number, number>()).entries()
          : Object.entries(this.s.hours[metric] ?? {}).map(
              ([h, n]) => [Number(h), n] as [number, number],
            );
        for (const [h, n] of source) {
          const i = dayIndex.get(torontoDate(h));
          if (i !== undefined) list[i]! += n;
        }
      } else
        for (const [date, n] of Object.entries(this.s.mcpDays)) {
          const i = dayIndex.get(date);
          if (i !== undefined) list[i] = n;
        }
      // Before a count's record began it is "not recorded"; before the first
      // star, charge or video there simply were none (zero).
      const unknownBefore = FROM_POSTHOG.has(metric) || metric === "mcp";
      if (metric === "diagrams" && this.s.saved) {
        const tracked = this.trackedSince();
        dates.forEach((d, i) => {
          if (d < tracked) list[i] = this.s.saved!.days[d] ?? 0;
        });
      }
      days[metric] = list.map((n, i) =>
        unknownBefore && dates[i]! < since[metric] ? null : n,
      );
    }
    days.visitors = dates.map((d) =>
      d < since.visitors ? null : (this.s.uniq.d[d] ?? 0),
    );
    // Days PostHog recorded nothing at all (it was off): not recorded, not zero.
    const gaps: Array<[string, string]> = [];
    dates.forEach((d, i) => {
      if (d >= today || d < since.pageviews || days.pageviews![i] !== 0) return;
      for (const metric of FROM_POSTHOG) days[metric]![i] = null;
      const last = gaps[gaps.length - 1];
      if (last && addDays(last[1], 1) === d) last[1] = d;
      else gaps.push([d, d]);
    });
    this.gaps = gaps;
    // Hours before a number was counted by the hour (diagrams before PostHog,
    // known only by the day) and on days PostHog was off: not recorded, not zero.
    for (const metric of FROM_POSTHOG) {
      const list = hours[metric];
      if (!list) continue;
      const start = torontoMidnight(
        metric === "diagrams" ? this.trackedSince() : since[metric],
      );
      hours[metric] = list.map((n, i) => {
        const h = hourStart + i * HOUR;
        if (h < start) return null;
        const d = torontoDate(h);
        return gaps.some(([g0, g1]) => g0 <= d && d <= g1) ? null : n;
      });
    }

    // The last two hours, by the minute (the hour shown and the one before).
    const minuteNow = nowSec - (nowSec % 60);
    const minuteStart = minuteNow - 119 * 60;
    const minutes: Record<string, Array<number | null>> = {};
    const minuteMoments: Partial<Record<Metric, number[]>> = {
      videos: this.videos.filter((t) => t >= minuteStart),
      stars: Object.values(this.s.stars).filter((t) => t >= minuteStart),
    };
    for (const metric of METRICS) {
      const list: Array<number | null> = [];
      for (let m = minuteStart; m <= minuteNow; m += 60) {
        if (metric === "visitors") list.push(this.minuteUniq.get(m) ?? 0);
        else if (metric === "mcp")
          list.push(m < this.s.mcp.since ? null : (this.s.mcp.min[m] ?? 0));
        else if (metric === "revenue" || metric === "sponsorRevenue") {
          let n = 0;
          for (const [t, cents, sponsor] of Object.values(this.s.charges))
            if (t >= m && t < m + 60 && (metric === "revenue" || sponsor))
              n += cents;
          list.push(n);
        } else if (minuteMoments[metric])
          list.push(
            minuteMoments[metric]!.filter((t) => t >= m && t < m + 60).length,
          );
        else list.push(this.minutes.get(metric)?.get(m) ?? 0);
      }
      minutes[metric] = list;
    }

    const data = {
      v: ++this.version,
      now: Date.now(),
      tz: TZ,
      here: this.here(),
      ready: !this.backfilling || this.historyTried,
      hours: { start: hourStart, m: hours },
      days: { start: FIRST_DAY, m: days },
      weeks: { visitors: this.s.uniq.w },
      months: { visitors: this.s.uniq.m },
      minutes: { start: minuteStart, m: minutes },
      sums: this.sums(nowSec, since),
      since,
      mcpHourSince: Number.isFinite(mcpHourSince) ? mcpHourSince : null,
      mcpSince: this.s.mcp.since || null,
      gaps: this.gaps,
      readAt: this.readAt,
      /** Diagrams before this day come from the saved ones (one per repo); the total saved. */
      savedUntil: this.s.saved ? this.trackedSince() : null,
      savedTotal: this.s.saved?.total ?? null,
      acted: this.s.acted,
      partials: this.s.partials,
      /** Median time to make a diagram (ms), for the short ranges. */
      medians: Object.fromEntries(
        Object.entries(this.exact).map(([r, e]) => [r, e?.median ?? null]),
      ),
      errors: this.errors,
    };
    const json = JSON.stringify(data);
    this.payload = { ...packPayload(json), etag: `"u${this.version}"` };
    this.changed(this.version);
  }

  /** Each range's numbers and the same stretch of the period before. */
  private gaps: Array<[string, string]> = [];

  /** Whether [a, b) touches a day PostHog recorded nothing. */
  private inGap(a: number, b: number): boolean {
    const from = torontoDate(a),
      to = torontoDate(b - 1);
    return this.gaps.some(([g0, g1]) => g0 <= to && g1 >= from);
  }

  private sums(now: number, since: Record<Metric, string>) {
    const out: Record<
      string,
      Record<string, [number | null, number | null]>
    > = {};
    for (const r of RANGES) {
      const w = rangeWindow(r, now)!;
      const exact = this.exact[r];
      const fresh = exact && now - exact.at < 5 * 60 ? exact.sums : null;
      const row: Record<string, [number | null, number | null]> = {};
      for (const metric of METRICS) {
        const gapBefore =
          FROM_POSTHOG.has(metric) &&
          w.prevFrom !== null &&
          w.prevTo !== null &&
          this.inGap(w.prevFrom, w.prevTo);
        if (metric === "visitors") {
          const p = this.presets[r];
          row[metric] = p ? [p[0], gapBefore ? null : p[1]] : [null, null];
          continue;
        }
        // Nothing to compare with when the period before is older than the record.
        const noPrev =
          gapBefore ||
          // A number that began inside the range has nothing before it to compare.
          torontoMidnight(since[metric]) > w.from ||
          w.prevFrom === null ||
          ((FROM_POSTHOG.has(metric) || metric === "mcp") &&
            w.prevFrom < torontoMidnight(since[metric])) ||
          // Saved diagrams (one per repo) undercount: no fair comparison with them.
          (metric === "diagrams" &&
            !!this.s.saved &&
            w.prevFrom < torontoMidnight(this.trackedSince())) ||
          // MCP by UTC day can't be cut at the same hour.
          (metric === "mcp" &&
            !w.long &&
            !(this.s.mcp.since && this.s.mcp.since <= w.prevFrom));
        const known = fresh?.[metric];
        if (known) {
          row[metric] = [known[0], noPrev ? null : known[1]];
          continue;
        }
        row[metric] = [
          this.windowSum(metric, w.from, now + 60, now),
          noPrev || w.prevFrom === null || w.prevTo === null
            ? null
            : this.windowSum(metric, w.prevFrom, w.prevTo, now),
        ];
      }
      out[r] = row;
    }
    return out;
  }

  /** Everyone who starred the repository: login -> when (seconds). */
  stargazers(): Record<string, number> {
    return this.s.stars;
  }

  starsReadAt(): number {
    return this.readAt.stars || this.s.starsFull;
  }

  /** The page's answer, ready to send. */
  view() {
    if (!this.payload) this.rebuild();
    return this.payload!;
  }

  // ---- top lists for a range -------------------------------------------------------

  /** MCP apps and tools over the UTC days a span touches. */
  private agentsIn(from: number, to: number) {
    const apps = new Map<string, number>();
    const tools = new Map<string, number>();
    const now = Math.min(to - 1, Math.floor(Date.now() / 1000));
    // Start at the first day there is anything to count.
    const known = Object.keys(this.s.mcpApps).sort();
    if (known[0] && known[0] > utcDate(from))
      from = Date.parse(known[0] + "T00:00:00Z") / 1000;
    const checker =
      /probe|scan|check|census|crawl|monitor|liveness|uptime|health|index|directory|catalog|registry|verif|survey|audit|watch|bot\b|bot$|rank|observ|inventory|lantern|beat/;
    for (let d = utcDate(from); d <= utcDate(now); d = addDays(d, 1)) {
      for (const [name, n] of Object.entries(this.s.mcpApps[d] ?? {})) {
        const key = checker.test(name) ? "Directory and uptime checkers" : name;
        apps.set(key, (apps.get(key) ?? 0) + n);
      }
      for (const [name, n] of Object.entries(this.s.mcpTools[d] ?? {}))
        tools.set(name, (tools.get(name) ?? 0) + n);
    }
    const top = (m: Map<string, number>, k: number) =>
      [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);
    const a = utcDate(from),
      b = utcDate(now);
    const withYear = a.slice(0, 4) !== b.slice(0, 4);
    const fmt = (d: string) =>
      new Date(d + "T12:00:00Z").toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        ...(withYear ? { year: "numeric" } : {}),
      });
    const agentDays =
      a === b ? fmt(a) + " UTC" : fmt(a) + " – " + fmt(b) + " UTC";
    return { agents: top(apps, 8), tools: top(tools, 4), agentDays };
  }

  cachedTop(range: string, span?: { from: number; to: number }) {
    const now = Math.floor(Date.now() / 1000);
    if (
      span
        ? !(
            span.from >= FIRST_SEC - DAY &&
            span.to <= now + DAY &&
            span.from < span.to
          )
        : !rangeWindow(range, now)
    )
      throw new Error("That range can't be read.");
    return this.tops.get(span ? `${span.from}-${span.to}` : range)?.view;
  }

  /**
   * The lists for a range, or for a span of bars the page picked (`span`,
   * seconds): what drove a spike.
   */
  async top(
    range: string,
    span?: { from: number; to: number },
  ): Promise<TopView> {
    const now = Math.floor(Date.now() / 1000);
    let window: { from: number; to: number; long: boolean };
    if (span) {
      if (
        !(span.to > span.from) ||
        span.from < FIRST_SEC - DAY ||
        span.to > now + DAY
      )
        throw new Error("That span can't be read.");
      window = { ...span, long: span.to - span.from > 31 * DAY };
    } else {
      const w = rangeWindow(range, now);
      if (!w) throw new Error("Unknown range.");
      window = { from: w.from, to: now + 60, long: w.long };
    }
    const key = span ? `${span.from}-${span.to}` : range;
    const ttl = window.long ? 10 * 60_000 : 60_000;
    const cached = this.tops.get(key);
    if (cached && Date.now() - cached.at < ttl) return cached.view;
    const pending = this.topping.get(key);
    // An older answer goes out at once while the new one is read.
    if (pending) return cached && !span ? cached.view : pending;
    const job = (async () => {
      // Two months or more of raw events: one person in ten (PostHog samples
      // by person), scaled up. Shorter spans read everything.
      const sample = window.to - window.from > 62 * DAY ? 10 : 1;
      const from = `events${sample > 1 ? ` sample 1/${sample}` : ""}`;
      const where = `timestamp >= fromUnixTimestamp(${window.from}) and timestamp < fromUnixTimestamp(${window.to}) and ${NOT_ME}`;
      const pv = `event = '$pageview' and ${where}`;
      const last = cached?.view;
      const errors: string[] = [];
      // Each list stands alone: one that fails keeps its last answer.
      const read = async (
        name:
          "countries" | "repos" | "sources" | "devices" | "videos" | "people",
        query: string,
      ): Promise<Array<[string | null, number]> | null> => {
        try {
          const rows = await this.hogql<[string | null, number]>(query, 90_000);
          return rows.map(([k, n]) => [k, n * sample]);
        } catch (error) {
          errors.push(name);
          console.error(
            JSON.stringify({
              event: "usage_top_failed",
              range,
              name,
              error: String(error),
            }),
          );
          return null;
        }
      };
      const [countries, repos, sources, devices, videos, people] =
        await Promise.all([
          read(
            "countries",
            `select properties.$geoip_country_code c, uniq(distinct_id) n from ${from} where ${pv} group by c order by n desc limit 9`,
          ),
          read(
            "repos",
            `select lower(properties.repo) r, count() n from ${from} where event in ('diagram_generated', 'diagram_viewed') and properties.repo is not null and ${where} group by r order by n desc limit 9`,
          ),
          read(
            "sources",
            `select ifNull(nullIf(properties.$session_entry_referring_domain, ''), '$direct') s, uniq(distinct_id) n from ${from} where ${pv} group by s order by n desc limit 12`,
          ),
          read(
            "devices",
            `select properties.$device_type d, uniq(distinct_id) n from ${from} where ${pv} group by d order by n desc limit 5`,
          ),
          read(
            "videos",
            `select lower(properties.$pathname) p, count() n from ${from} where event = 'video_started' and ${where} group by p order by n desc limit 16`,
          ),
          // Different people over a picked span (bars can't be added up for that).
          span
            ? read(
                "people",
                `select 'all', uniq(distinct_id) from ${from} where ${pv}`,
              )
            : Promise.resolve(null),
        ]);
      const clean = (rows: Array<[string | null, number]>) =>
        rows.filter((r): r is [string, number] => !!r[0]);
      const view: TopView = {
        range,
        at: Date.now(),
        sampled: sample > 1,
        stale: errors,
        countries: countries
          ? clean(countries).slice(0, 8)
          : (last?.countries ?? null),
        repos: repos ? clean(repos).slice(0, 8) : (last?.repos ?? null),
        sources: sources
          ? sources
              .map(([s, n]): [string, number] => [
                !s || s === "$direct" ? "Direct" : s.replace(/^www\./, ""),
                n,
              ])
              .filter(([s]) => s !== "gitdiagram.com")
              .slice(0, 8)
          : (last?.sources ?? null),
        devices: devices ? clean(devices) : (last?.devices ?? []),
        people: people?.[0]?.[1] ?? null,
        // Plays by page: a repo's video page, or the reels feed.
        videos: videos
          ? [
              ...clean(videos)
                .reduce((by, [p, n]) => {
                  const k =
                    p === "/reels"
                      ? "Reels feed"
                      : p
                          .toLowerCase()
                          .replace(/^\//, "")
                          .replace(/\/video\/?$/, "");
                  return by.set(k, (by.get(k) ?? 0) + n);
                }, new Map<string, number>())
                .entries(),
            ]
              .sort((a, b) => b[1] - a[1])
              .slice(0, 8)
          : (last?.videos ?? null),
        ...this.agentsIn(window.from, window.to),
      };
      // A failed list is asked again in a minute, not after the long wait.
      if (span && this.tops.size > 60)
        for (const k of [...this.tops.keys()]
          .filter((k) => k.includes("-"))
          .slice(0, 20))
          this.tops.delete(k);
      this.tops.set(key, {
        at: errors.length ? Date.now() - ttl + 60_000 : Date.now(),
        view,
      });
      if (!span) {
        this.rebuildTopsPayload(true);
        this.save();
      }
      return view;
    })().finally(() => this.topping.delete(key));
    job.catch(() => undefined);
    this.topping.set(key, job);
    return cached && !span ? cached.view : job;
  }
}

/**
 * Where a range begins (seconds), as the page draws it, and the stretch it is
 * compared with: the period before, cut at the same point (today so far
 * against yesterday up to this time). Null before PostHog began.
 */
export function rangeWindow(
  range: string,
  now: number,
): {
  from: number;
  prevFrom: number | null;
  prevTo: number | null;
  long: boolean;
} | null {
  const today = torontoDate(now);
  const days = (n: number, long: boolean) => {
    const from = torontoMidnight(addDays(today, -(n - 1)));
    const prevFrom = torontoMidnight(addDays(today, -(2 * n - 1)));
    return {
      from,
      prevFrom: prevFrom >= FIRST_SEC ? prevFrom : null,
      prevTo: prevFrom >= FIRST_SEC ? prevFrom + (now - from) : null,
      long,
    };
  };
  switch (range) {
    // The last hour and day as the page draws them: 60 whole minutes and 24
    // whole hours, the newest one still running.
    case "h1": {
      const from = now - (now % 60) - 59 * 60;
      return { from, prevFrom: from - HOUR, prevTo: now - HOUR, long: false };
    }
    case "h24": {
      const from = now - (now % HOUR) - 23 * HOUR;
      return { from, prevFrom: from - DAY, prevTo: now - DAY, long: false };
    }
    case "today":
      return days(1, false);
    case "d7":
      return days(7, false);
    case "d14":
      return days(14, true);
    case "d30":
      return days(30, true);
    case "d90":
      return days(90, true);
    case "y1":
      return days(365, true);
    case "all":
      return { from: FIRST_SEC, prevFrom: null, prevTo: null, long: true };
    default:
      return null;
  }
}
