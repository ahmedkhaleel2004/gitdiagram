import "server-only";

import OpenAI, { toFile } from "openai";
import { errorText, logEvent } from "~/server/log";
import type { HeardWord } from "./voice-alignment";

// Hears the words of a take and when each is said. Whisper large v3 turbo on
// Workers AI does it, inside Cloudflare's free daily allowance, through the
// site's Worker, which holds the binding (this runs in a video container; the
// route is api/internal/narration-words). Its words start early after a
// pause, which voice-alignment.ts corrects from the audio itself: measured on
// 24 films, that is closer to the voice than whisper-1 was
// (experiments/video-whisper-workers-ai).
//
// OpenAI's whisper-1 stands in when that call fails, and times videos made
// outside a container (local development). OpenAI shuts it down on
// 2027-02-26 and has no other model that returns word times.

// Both of its Whispers put a word's start this long before it is said.
const CLOUDFLARE_STARTS_EARLY_BY_SECONDS = 0.08;
// The route tries two models; the slowest answer measured took 15 s.
const ROUTE_TIMEOUT_MS = 75_000;
const OPENAI_USD_PER_MINUTE = 0.006;

export interface HeardTake {
  words: HeardWord[];
  /** Seconds the model puts a word's start before it is said. */
  startsEarlyBy: number;
  costUsd: number;
}

async function hearOnCloudflare(
  origin: string,
  mp3: Buffer,
  seconds: number,
  signal?: AbortSignal,
): Promise<HeardTake> {
  const timeout = AbortSignal.timeout(ROUTE_TIMEOUT_MS);
  const response = await fetch(
    new URL(
      `/api/internal/narration-words?seconds=${Math.ceil(seconds)}`,
      origin,
    ),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.CRON_SECRET?.trim() ?? ""}`,
        "content-type": "audio/mpeg",
      },
      body: new Uint8Array(mp3),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    },
  );
  const body = (await response.json().catch(() => null)) as {
    words?: HeardWord[];
    error?: string;
  } | null;
  if (!response.ok || !body?.words?.length)
    throw new Error(
      `Workers AI timing failed (${response.status}): ${body?.error ?? "no words"}`,
    );
  return {
    words: body.words,
    startsEarlyBy: CLOUDFLARE_STARTS_EARLY_BY_SECONDS,
    costUsd: 0,
  };
}

/** No prompt: given the script as one, whisper-1 dropped or invented words. */
async function hearOnOpenAI(
  mp3: Buffer,
  seconds: number,
  signal?: AbortSignal,
): Promise<HeardTake> {
  const transcription = await new OpenAI().audio.transcriptions.create(
    {
      model: "whisper-1",
      file: await toFile(mp3, "take.mp3", { type: "audio/mpeg" }),
      response_format: "verbose_json",
      timestamp_granularities: ["word"],
    },
    { signal },
  );
  return {
    words: transcription.words ?? [],
    startsEarlyBy: 0,
    costUsd: (seconds / 60) * OPENAI_USD_PER_MINUTE,
  };
}

/** The words heard in a take of `seconds`, with times. */
export async function hearWords(
  mp3: Buffer,
  seconds: number,
  signal?: AbortSignal,
): Promise<HeardTake> {
  // Set in a video container: the site, as the container reaches it.
  const origin = process.env.REVALIDATE_ORIGIN?.trim();
  if (origin)
    try {
      return await hearOnCloudflare(origin, mp3, seconds, signal);
    } catch (error) {
      signal?.throwIfAborted();
      logEvent("warn", "video.voice.words_fallback", {
        to: "whisper-1",
        error: errorText(error),
      });
    }
  return hearOnOpenAI(mp3, seconds, signal);
}
