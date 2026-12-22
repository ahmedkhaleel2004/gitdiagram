import "server-only";

import { cloudflareContext } from "~/server/cloudflare-context";
import { errorText, logEvent } from "~/server/log";
import { upstashPipeline } from "~/server/storage/upstash";
import type { HeardWord } from "./voice-alignment";

// Whisper on Workers AI, called through the server Workers' AI binding.

const TURBO = "@cf/openai/whisper-large-v3-turbo";
/** The first Whisper: hears a little less, and stands in for turbo. */
const ORIGINAL = "@cf/openai/whisper";
const TIMEOUT_MS = 35_000;

// Workers AI gives 10,000 neurons a day (UTC) and bills the card past them;
// both models use under 47 a minute of audio, so 10,000 last 212 minutes.
// This stops at 170, about 130 films, and leaves the rest for tests.
const FREE_SECONDS_A_DAY = 170 * 60;
const COUNT_KEEP_SECONDS = 2 * 24 * 60 * 60;

interface AiBinding {
  run(model: string, input: unknown): Promise<unknown>;
}

interface WhisperAnswer {
  words?: HeardWord[];
  segments?: Array<{ words?: HeardWord[] }>;
}

/** Counts `seconds` toward the day and throws once the free allowance is spent. */
async function holdFreeSeconds(seconds: number) {
  const key = `video:v1:timing-seconds:${new Date().toISOString().slice(0, 10)}`;
  const [used] = await upstashPipeline([
    ["HINCRBY", key, "seconds", Math.ceil(seconds)],
    ["EXPIRE", key, COUNT_KEEP_SECONDS],
  ]);
  const total = Number(used?.result);
  if (!Number.isFinite(total))
    throw new Error("The day's Workers AI use could not be read.");
  if (total > FREE_SECONDS_A_DAY)
    throw new Error("The day's free Workers AI allowance is used up.");
}

function within<T>(work: Promise<T>, model: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${model} took too long.`)),
        TIMEOUT_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

const wordsOf = (answer: unknown): HeardWord[] => {
  const { words, segments } = (answer ?? {}) as WhisperAnswer;
  const heard = words ?? (segments ?? []).flatMap((part) => part.words ?? []);
  return heard.map(({ word, start, end }) => ({ word, start, end }));
};

/** The words said in an MP3 of `seconds`, and the model that heard them. */
export async function hearOnWorkersAi(
  mp3: Buffer,
  seconds: number,
): Promise<{ words: HeardWord[]; model: string }> {
  const ai = cloudflareContext()?.env.AI as AiBinding | undefined;
  if (!ai) throw new Error("This server has no Workers AI binding.");
  const attempts: Array<[model: string, input: () => unknown]> = [
    // Without conditioning on its own earlier text: with it, turbo repeated
    // or bunched up the last words of 4 films in 24.
    [
      TURBO,
      () => ({
        audio: mp3.toString("base64"),
        language: "en",
        condition_on_previous_text: false,
      }),
    ],
    [ORIGINAL, () => ({ audio: [...mp3] })],
  ];
  let failure: unknown;
  for (const [model, input] of attempts) {
    await holdFreeSeconds(seconds);
    try {
      const words = wordsOf(await within(ai.run(model, input()), model));
      if (words.length) return { words, model };
      throw new Error(`${model} heard no words.`);
    } catch (error) {
      failure = error;
      logEvent("warn", "video.voice.workers_ai_retry", {
        model,
        error: errorText(error),
      });
    }
  }
  throw failure;
}
