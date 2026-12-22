import "server-only";

import type { AdminState } from "~/features/admin/types";
import { readClaudeCredit } from "~/server/admin/claude-credit";
import { readControlsForDisplay } from "~/server/admin/controls";
import {
  createPresenceToken,
  presenceSocketUrl,
} from "~/server/admin/live-events";
import { videoUsageToday } from "~/server/explainer/limits";
import { readVideoHealth } from "~/server/explainer/run-journal";
import { voiceExpiry } from "~/server/explainer/vertex-voice";
import * as voice from "~/server/explainer/voice";
import { readComplimentaryUsageToday } from "~/server/generate/complimentary-gate";
import { getMcpUsage } from "~/server/mcp/usage";
import { outliveRequest } from "~/server/shared-read";

// The dashboard polls this every 5 s. The two balances come from outside
// services (state worker, Anthropic) that can be slow, so each gets a short
// deadline of its own and shows as unreadable past it, rather than holding up
// the switches and budgets. A late answer is not wasted: both are cached, so
// the next poll gets it.

const BALANCE_DEADLINE_MS = 3_000;
// The voice budget moves only as videos are voiced.
const VOICE_CACHE_MS = 30_000;

async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

/** Rejects once `ms` pass; the work itself carries on. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Too slow.")), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

let voiceCache: { at: number; usd: Promise<number | null> } | null = null;

/** The voice budget, read from the state worker at most every half minute. */
function cachedVoiceCredit(now = Date.now()): Promise<number | null> {
  if (!voiceCache || now - voiceCache.at > VOICE_CACHE_MS)
    voiceCache = {
      at: now,
      usd: outliveRequest(voice.voiceCreditUsd().catch(() => null)),
    };
  return voiceCache.usd;
}

async function claudeCreditState(): Promise<AdminState["claudeCredit"]> {
  try {
    return (await within(readClaudeCredit(), BALANCE_DEADLINE_MS)) ?? "no-key";
  } catch {
    return "unreadable";
  }
}

// Poll today's counters live. The previous six days only need reading again
// after midnight UTC (and occasionally to catch late writes at the boundary).
let history:
  | {
      day: string;
      expires: number;
      days: Awaited<ReturnType<typeof getMcpUsage>>;
    }
  | undefined;

/** Agents' MCP calls: today, the last 7 days, and the week's clients. */
async function mcpUsage(): Promise<AdminState["mcp"]> {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const cached =
    history?.day === day && history.expires > now ? history.days : null;
  const days = await getMcpUsage(cached ? 1 : 7, now);
  if (cached) days.push(...cached);
  else history = { day, expires: now + 60 * 60_000, days: days.slice(1) };
  const clients = new Map<string, number>();
  for (const day of days)
    for (const [name, count] of Object.entries(day.clients))
      clients.set(name, (clients.get(name) ?? 0) + count);
  return {
    today: days[0]?.calls ?? 0,
    week: days.reduce((sum, day) => sum + day.calls, 0),
    clients: [...clients].sort((left, right) => right[1] - left[1]),
  };
}

/** Everything the dashboard polls: switches, today's budgets, balances. */
export async function readAdminState(): Promise<AdminState> {
  const [
    { controls, unreadable: controlsUnreadable },
    video,
    videoHealth,
    voicePausedUntil,
    voiceCreditUsd,
    claudeCredit,
    diagramQuota,
    mcp,
  ] = await Promise.all([
    readControlsForDisplay({ fresh: true }),
    orNull(videoUsageToday()),
    orNull(readVideoHealth()),
    orNull(voice.voicePausedUntil()),
    orNull(within(cachedVoiceCredit(), BALANCE_DEADLINE_MS)),
    claudeCreditState(),
    orNull(readComplimentaryUsageToday()),
    orNull(mcpUsage()),
  ]);
  const url = presenceSocketUrl();
  const token = createPresenceToken();
  return {
    now: Date.now(),
    controls,
    controlsUnreadable,
    video,
    videoHealth,
    voicePausedUntil,
    voiceCreditUsd,
    voiceEndsAt: Number.isFinite(voiceExpiry()) ? voiceExpiry() : null,
    claudeCredit,
    diagramQuota,
    mcp,
    presence: url && token ? { url, token } : null,
    deployment: {
      commit: process.env.GIT_COMMIT_SHA?.slice(0, 7) ?? null,
    },
  };
}
