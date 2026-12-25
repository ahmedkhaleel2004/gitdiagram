import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import { logEvent } from "~/server/log";
import { upstashCommand } from "~/server/storage/upstash";

// Nothing stands in for Claude by default (planner.ts), so an empty Claude
// credit pauses new videos: visitors and buyers are told before they start,
// instead of every run failing. It lifts on its own, and the first video
// after that finds out whether there is credit again.

const PAUSE_KEY = "video:v1:claude:paused-until";
const PAUSE_MS = 10 * 60_000;

/** The Claude API credit has run out (or its spend limit is reached). */
export class VideoCreditError extends Error {}

export function isOutOfClaudeCredit(error: unknown): boolean {
  return (
    error instanceof Anthropic.APIError &&
    (error.type === "billing_error" ||
      /credit balance is too low|API usage limits/i.test(error.message))
  );
}

export async function pauseForClaudeCredit(): Promise<void> {
  const until = Date.now() + PAUSE_MS;
  logEvent("error", "video.claude.paused", {
    reason: "credit",
    until: new Date(until).toISOString(),
  });
  await upstashCommand(["SET", PAUSE_KEY, String(until), "PX", PAUSE_MS]).catch(
    () => undefined,
  );
}

export async function isPausedForClaudeCredit(): Promise<boolean> {
  const until = await upstashCommand<string | null>(["GET", PAUSE_KEY]);
  return Number(until) > Date.now();
}
