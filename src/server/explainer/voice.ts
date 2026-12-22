import "server-only";

import { runProcess } from "~/server/child-process";
import { logEvent } from "~/server/log";
import { upstashCommand } from "~/server/storage/upstash";
import type { Pronunciation } from "./script";
import { hearWords } from "./voice-words";
import {
  alignTake,
  findPauses,
  snapToPauses,
  type TimedWord,
} from "./voice-alignment";

import {
  reserveVoice,
  voiceConnection,
  voiceExpiry,
  voiceCreditUsd,
  voiceResult,
  VoiceUnavailableError,
} from "./vertex-voice";
export { voiceCreditUsd, VoiceUnavailableError };

// Keep Charon, the voice chosen in experiments/voices, and the same 24 kHz
// raw PCM for timing and encoding. Vertex reads the whole script in one go.
// Names it would misread are spelled out in the style, so the script, its
// captions and its timings keep the real spelling (experiments/video-ending).
const VOICE_MODEL = "google/gemini-3.8-flash-tts";
const VOICE_NAME = "Charon";
const STYLE =
  "a warm, confident senior engineer telling a smart colleague the story of a project they love; natural conversational pace with varied rhythm, breathing at commas and full stops";
// One take of a film's script (about 85 s of speech) comes back in about 30 s.
const TAKE_TIMEOUT_MS = 90_000;
const PAUSE_KEY = "video:v1:voice:paused-until";
// How long new videos wait after the balance ran out before trying again.
const OUT_OF_CREDIT_PAUSE_MS = 10 * 60_000;
// The take's format: 24 kHz, mono, 16-bit.
const PCM_SAMPLE_RATE = 24_000;
const PCM_BYTES_PER_SECOND = PCM_SAMPLE_RATE * 2;
// Encoding a minute of speech takes ffmpeg well under a second.
const ENCODE_TIMEOUT_MS = 30_000;

export function isVoiceConfigured(): boolean {
  return Boolean(
    process.env.VIDEO_VERTEX_CREDENTIALS?.trim() &&
    Date.now() < voiceExpiry() &&
    process.env.OPENAI_API_KEY?.trim(),
  );
}

/** When paused new videos may start again (ms), or null when they may now. */
export async function voicePausedUntil(): Promise<number | null> {
  const left = await voiceCreditUsd();
  if (left !== null && left < 1) return Date.now() + OUT_OF_CREDIT_PAUSE_MS;
  const until = Number(await upstashCommand<string | null>(["GET", PAUSE_KEY]));
  return until > Date.now() ? until : null;
}

async function pauseVoice(ms: number, reason: string) {
  const until = Date.now() + ms;
  logEvent("error", "video.voice.paused", {
    reason,
    until: new Date(until).toISOString(),
  });
  await upstashCommand(["SET", PAUSE_KEY, String(until), "PX", ms]).catch(
    () => undefined,
  );
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason as Error);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Ask for raw 24 kHz mono 16-bit PCM so no WAV header reaches the encoder. */
async function requestTake(text: string, style: string, signal?: AbortSignal) {
  const { url, token } = await voiceConnection(signal);
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(TAKE_TIMEOUT_MS);
    const settle = await reserveVoice();
    const started = Date.now();
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text, speech_metadata: { style } }],
          },
        ],
        generationConfig: {
          speechConfig: { voiceConfig: { voice: VOICE_NAME } },
          responseFormat: [
            { audio: { mimeType: "AUDIO_L16", sampleRate: 24000 } },
          ],
        },
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) await settle(0);
    if ([401, 402, 403].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      await pauseVoice(OUT_OF_CREDIT_PAUSE_MS, "credit");
      throw new VoiceUnavailableError("Google voice access is unavailable.");
    }
    // Busy upstream or a server error: tried again, a little later each time.
    // The unread body is let go first, so it does not hold the connection.
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      await response.body?.cancel().catch(() => undefined);
      await wait(1_500 * 2 ** attempt, signal);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`The voice failed (${response.status}).`);
    }
    const take = voiceResult(await response.json(), started);
    await settle(take.costUsd);
    return take;
  }
}

/** The PCM take as the 44.1 kHz, 128 kbps MP3 every stored take uses. */
async function toMp3(pcm: Buffer, signal?: AbortSignal): Promise<Buffer> {
  const ffmpeg = (await import("ffmpeg-static")).default as unknown as
    string | null;
  if (!ffmpeg) throw new Error("No ffmpeg binary for this platform.");
  return runProcess(
    ffmpeg,
    [
      "-loglevel",
      "error",
      "-f",
      "s16le",
      "-ar",
      "24000",
      "-ac",
      "1",
      "-i",
      "pipe:0",
      "-ar",
      "44100",
      "-codec:a",
      "libmp3lame",
      "-b:a",
      "128k",
      "-f",
      "mp3",
      "pipe:1",
    ],
    {
      input: pcm,
      stdout: true,
      signal,
      timeoutMs: ENCODE_TIMEOUT_MS,
      label: "ffmpeg",
    },
  );
}

// Share of script words the transcription must hear exactly for its times to
// be trusted; a clean take scores above 0.9 (names like "Zustand" can differ).
const MIN_MATCHED = 0.75;

export interface Take {
  /** The whole take as MP3. */
  audio: Buffer;
  /** Every word of the script (runs of non-space) with its time in the take. */
  words: TimedWord[];
  /** The take's exact length. */
  seconds: number;
  /** The model and voice that read it. */
  voice: string;
  /** What every take recorded and its transcription cost, estimated. */
  costUsd: number;
}

/**
 * The whole script as one take, as MP3, with every word timed.
 *
 * A transcription that hears too little of the script would put scenes on
 * the wrong words, so the script is read once more (a new reading is usually
 * heard cleanly). If that one is not heard well either, its words are spread
 * over the take by length rather than failing a run already paid for.
 */
export async function speak(
  text: string,
  say: Pronunciation[] = [],
  signal?: AbortSignal,
): Promise<Take> {
  const style = [
    STYLE,
    ...say.map(
      ({ name, sounds }) => `The name "${name}" is pronounced "${sounds}"`,
    ),
  ].join(". ");
  let costUsd = 0;
  for (let attempt = 0; ; attempt++) {
    const { pcm, costUsd: price } = await requestTake(text, style, signal);
    const seconds = pcm.length / PCM_BYTES_PER_SECOND;
    costUsd += price;
    const audio = await toMp3(pcm, signal);
    const heard = await hearWords(audio, seconds, signal);
    costUsd += heard.costUsd;
    const alignment = alignTake(text, heard.words, seconds);
    const take = { audio, seconds, voice: `${VOICE_MODEL}:${VOICE_NAME}` };
    if (alignment.total && alignment.matched / alignment.total >= MIN_MATCHED)
      return {
        ...take,
        words: snapToPauses(
          text,
          alignment.words,
          findPauses(pcm, PCM_SAMPLE_RATE),
          heard.startsEarlyBy,
        ),
        costUsd,
      };
    if (attempt >= 1) {
      logEvent("warn", "video.voice.untimed", {
        matched: alignment.matched,
        words: alignment.total,
        seconds: Number(seconds.toFixed(1)),
      });
      return { ...take, words: alignTake(text, [], seconds).words, costUsd };
    }
  }
}
