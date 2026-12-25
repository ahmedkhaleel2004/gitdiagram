import "server-only";

import type { ClaudeCredit } from "~/features/admin/types";
import {
  claudeCostUsd,
  claudePrice,
  HIGHEST_CLAUDE_PRICE,
} from "~/server/anthropic-pricing";
import { errorText, logEvent } from "~/server/log";
import { outliveRequest } from "~/server/shared-read";
import { upstashCommand } from "~/server/storage/upstash";

// Anthropic has no API for the prepaid credit balance, only for what was spent.
// So the operator enters the balance the Console shows (after each top-up), and
// the dashboard subtracts everything the organization has spent since, read
// from the Admin API with ANTHROPIC_ADMIN_KEY. Auto-reload must stay off for
// the result to hold: a reload adds credit this can't see.
//
// The cost report is exact but only has finished UTC days, and the usage report
// only has finished hours or minutes. So the time since the balance was entered
// is split: minute buckets up to the next whole hour, hourly buckets to the end
// of that day, the cost report for whole days, then hourly and minute buckets
// again for today.

const API = "https://api.anthropic.com/v1/organizations";
const KEY = "admin:v1:claude-credit";
// Anthropic asks for at most one poll a minute; the dashboard polls every 5 s.
const CACHE_MS = 60_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const WEB_SEARCH_USD = 0.01;

export type CostWindow =
  | { source: "usage"; width: "1m" | "1h"; from: number; to: number }
  | { source: "cost"; from: number; to: number };

const floorTo = (ms: number, unit: number) => Math.floor(ms / unit) * unit;
const ceilTo = (ms: number, unit: number) => Math.ceil(ms / unit) * unit;

/** The report windows that together cover [since, now) without overlap. */
export function costWindows(since: number, now: number): CostWindow[] {
  const start = ceilTo(since, MINUTE);
  const nextHour = ceilTo(start, HOUR);
  const nextDay = ceilTo(start, DAY);
  const today = floorTo(now, DAY);
  const thisHour = floorTo(now, HOUR);
  const windows: CostWindow[] = [];
  const usage = (width: "1m" | "1h", from: number, to: number) => {
    if (to > from) windows.push({ source: "usage", width, from, to });
  };

  if (nextHour > thisHour) {
    usage("1m", start, now);
    return windows;
  }
  usage("1m", start, nextHour);
  if (nextDay <= today) {
    usage("1h", nextHour, nextDay);
    if (today > nextDay)
      windows.push({ source: "cost", from: nextDay, to: today });
    usage("1h", today, thisHour);
  } else {
    usage("1h", nextHour, thisHour);
  }
  usage("1m", thisHour, now);
  return windows;
}

interface UsageResult {
  model: string | null;
  uncached_input_tokens: number;
  cache_creation?: {
    ephemeral_1h_input_tokens?: number;
    ephemeral_5m_input_tokens?: number;
  };
  cache_read_input_tokens: number;
  output_tokens: number;
  server_tool_use?: { web_search_requests?: number };
}

/** List-price cost in USD of one usage report row. */
export function priceUsage(row: UsageResult): number {
  // Unknown models are priced as the most expensive one, so the balance errs low.
  // A row sums many requests, so a per-request long-prompt rate cannot be
  // told here; the site's prompts stay under it.
  const price = {
    ...((row.model && claudePrice(row.model)) || HIGHEST_CLAUDE_PRICE),
    longPrompt: undefined,
  };
  const writes = row.cache_creation ?? {};
  const tokenCost = claudeCostUsd(price, {
    input: row.uncached_input_tokens,
    cacheWrite5m: writes.ephemeral_5m_input_tokens,
    cacheWrite1h: writes.ephemeral_1h_input_tokens,
    cacheRead: row.cache_read_input_tokens,
    output: row.output_tokens,
  });
  return (
    tokenCost + (row.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD
  );
}

async function report<T>(
  path: string,
  params: Record<string, string>,
): Promise<T[]> {
  const key = process.env.ANTHROPIC_ADMIN_KEY?.trim();
  if (!key) throw new Error("ANTHROPIC_ADMIN_KEY is not set.");
  const rows: T[] = [];
  let page: string | null = null;
  do {
    const query = new URLSearchParams(params);
    if (page) query.set("page", page);
    const response = await fetch(`${API}/${path}?${query}`, {
      headers: { "anthropic-version": "2023-06-01", "x-api-key": key },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok)
      throw new Error(`Anthropic ${path} failed (${response.status})`);
    const body = (await response.json()) as {
      data: { results: T[] }[];
      has_more: boolean;
      next_page: string | null;
    };
    for (const bucket of body.data) rows.push(...bucket.results);
    page = body.has_more ? body.next_page : null;
  } while (page);
  return rows;
}

async function windowCost(window: CostWindow): Promise<number> {
  const range = {
    starting_at: new Date(window.from).toISOString(),
    ending_at: new Date(window.to).toISOString(),
  };
  if (window.source === "cost") {
    // Amounts are decimal strings in cents.
    const rows = await report<{ amount: string }>("cost_report", {
      ...range,
      limit: "31",
    });
    return rows.reduce((sum, row) => sum + Number(row.amount) / 100, 0);
  }
  const rows = await report<UsageResult>("usage_report/messages", {
    ...range,
    bucket_width: window.width,
    limit: window.width === "1m" ? "1440" : "168",
    "group_by[]": "model",
  });
  return rows.reduce((sum, row) => sum + priceUsage(row), 0);
}

/** The balance the operator last read off the Console, and when. */
async function readAnchor(): Promise<{ usd: number; at: number } | null> {
  const fields = await upstashCommand<string[] | null>(["HGETALL", KEY]);
  const map = new Map<string, string>();
  for (let index = 0; index + 1 < (fields?.length ?? 0); index += 2)
    map.set(fields![index]!, fields![index + 1]!);
  const usd = Number(map.get("usd"));
  const at = Number(map.get("at"));
  return Number.isFinite(usd) && Number.isSafeInteger(at) && at > 0
    ? { usd, at }
    : null;
}

// The credit last worked out, from which entered balance (its `setAt`, so an
// instance notices a balance entered through another one), and when.
// Failures are kept too, here for a minute and for every instance as long as a
// success (SHARED_MS): an invalid key or a 429 must not turn into a report
// request on every poll.
let cache: {
  at: number;
  setAt: number | null;
  credit: Promise<ClaudeCredit>;
} | null = null;

async function computeCredit(
  anchor: { usd: number; at: number } | null,
  now: number,
): Promise<ClaudeCredit> {
  if (!anchor) return { setUsd: null, setAt: null, spentUsd: 0 };
  const costs = await Promise.all(
    costWindows(Math.min(anchor.at, now), now).map(windowCost),
  );
  const spentUsd = costs.reduce((sum, cost) => sum + cost, 0);
  return { setUsd: anchor.usd, setAt: anchor.at, spentUsd };
}

/**
 * The Claude API credit left, as the last entered Console balance minus the
 * spend since. Null when there is no admin key; throws when a report fails.
 */
export async function readClaudeCredit(): Promise<ClaudeCredit | null> {
  if (!process.env.ANTHROPIC_ADMIN_KEY?.trim()) return null;
  const now = Date.now();
  // One small Redis read per poll, so a balance entered through any instance
  // shows on every instance at once, not when each one's minute runs out.
  const anchor = await readAnchor();
  const setAt = anchor?.at ?? null;
  if (!cache || now - cache.at > CACHE_MS || cache.setAt !== setAt) {
    const credit = outliveRequest(sharedCredit(anchor, now));
    credit.catch(() => undefined); // Each caller still sees the failure.
    cache = { at: now, setAt, credit };
  }
  return cache.credit;
}

// The last read, shared by every instance through Redis: each instance only
// caches for itself, and a dashboard polling every few seconds reaches many
// of them, which together went over Anthropic's rate limit for these reports.
const SHARED_KEY = "admin:v1:claude-credit-read";
// Anthropic allows 90 usage-report requests an hour and a read takes up to
// three, so the shared read is kept for five minutes (about 36 an hour).
const SHARED_MS = 5 * 60_000;
const SHARED_LOCK = "admin:v1:claude-credit-read:lock";

interface SharedRead {
  at: number;
  setAt: number | null;
  /** Null: the read failed (kept for SHARED_MS, like a success). */
  spentUsd: number | null;
}

async function readShared(): Promise<SharedRead | null> {
  try {
    const raw = await upstashCommand<string | null>(["GET", SHARED_KEY]);
    return raw ? (JSON.parse(raw) as SharedRead) : null;
  } catch {
    return null;
  }
}

function fromShared(read: SharedRead, anchor: { usd: number; at: number }) {
  if (read.spentUsd === null)
    throw new Error("The last read of the Claude spend report failed.");
  return { setUsd: anchor.usd, setAt: anchor.at, spentUsd: read.spentUsd };
}

async function sharedCredit(
  anchor: { usd: number; at: number } | null,
  now: number,
): Promise<ClaudeCredit> {
  if (!anchor) return computeCredit(anchor, now);
  const setAt = anchor.at;
  const shared = await readShared();
  const usable = shared?.setAt === setAt ? shared : null;
  if (usable && now - usable.at <= SHARED_MS) return fromShared(usable, anchor);
  // Another instance is reading it right now: its last answer will do.
  const locked = await upstashCommand<string | null>([
    "SET",
    SHARED_LOCK,
    "1",
    "NX",
    "EX",
    30,
  ]).catch(() => "OK");
  if (locked !== "OK" && usable) return fromShared(usable, anchor);
  const store = (spentUsd: number | null) =>
    upstashCommand([
      "SET",
      SHARED_KEY,
      JSON.stringify({ at: now, setAt, spentUsd } satisfies SharedRead),
      "EX",
      3600,
    ]).catch(() => undefined);
  try {
    const credit = await computeCredit(anchor, now);
    await store(credit.spentUsd);
    return credit;
  } catch (error) {
    // Once per read, not per poll: the dashboard only says "unreadable".
    logEvent("warn", "admin.claude_credit.report_failed", {
      error: errorText(error),
    });
    await store(null);
    throw error;
  }
}

/**
 * Record the balance the Console shows right now, e.g. after a top-up.
 * Returns the credit as it now stands: nothing spent since.
 */
export async function setClaudeCredit(usd: number): Promise<ClaudeCredit> {
  const at = Date.now();
  await upstashCommand(["HSET", KEY, "usd", String(usd), "at", at]);
  const credit: ClaudeCredit = { setUsd: usd, setAt: at, spentUsd: 0 };
  cache = { at, setAt: at, credit: Promise.resolve(credit) };
  return credit;
}
