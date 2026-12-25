import { hearOnWorkersAi } from "~/server/explainer/workers-ai-words";
import { cronRefusal } from "~/server/http/shared-secret";
import { errorText, logEvent } from "~/server/log";

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };
// A take is about 1.3 MB at 128 kbps (80 s); the longest script fits twice.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SECONDS = 240;

/**
 * The words said in an MP3, with times, heard by Workers AI. The video
 * container calls it with CRON_SECRET (voice-words.ts), since only a Worker
 * has the binding. `?seconds=` is the take's length, counted against the
 * day's free allowance.
 */
export async function POST(request: Request) {
  const refused = cronRefusal(request);
  if (refused) return refused;
  const seconds = Number(new URL(request.url).searchParams.get("seconds"));
  const audio = Buffer.from(await request.arrayBuffer());
  if (!(seconds > 0 && seconds <= MAX_SECONDS) || !audio.length)
    return Response.json(
      { ok: false, error: "Expected an MP3 body and ?seconds=, up to 240." },
      { status: 400, headers: HEADERS },
    );
  if (audio.length > MAX_BYTES)
    return Response.json(
      { ok: false, error: "The audio is too large." },
      { status: 413, headers: HEADERS },
    );
  try {
    const heard = await hearOnWorkersAi(audio, seconds);
    return Response.json({ ok: true, ...heard }, { headers: HEADERS });
  } catch (error) {
    logEvent("warn", "video.voice.workers_ai_failed", {
      error: errorText(error),
    });
    return Response.json(
      { ok: false, error: errorText(error, 200) },
      { status: 503, headers: HEADERS },
    );
  }
}
