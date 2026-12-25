import { beginWork } from "~/server/drain";
import { beginVideoSegment } from "~/server/render-load";
import { readIntEnv } from "~/server/env";
import { jsonErrorResponse } from "~/server/http/same-origin-json";
import { errorText, logEvent } from "~/server/log";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { storePoster } from "~/server/explainer/posters";
import { renderHostStats, renderVideoSegment } from "~/server/explainer/render";
import { filmName, isWanted } from "~/server/explainer/render-ahead";
import { internalOrigin } from "~/server/explainer/render-origin";
import {
  encodeSegmentEvent,
  SEGMENT_AHEAD_HEADER,
  SEGMENT_BUSY_HEADER,
  segmentJobSchema,
  verifySegmentJob,
  type SegmentEvent,
} from "~/server/explainer/segments";
import { readVideoArtifact } from "~/server/explainer/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Above one attempt's timeout (SEGMENT_ATTEMPT_MS), which the caller enforces.
export const maxDuration = 300;

/**
 * Chromium renders running on this instance. Fluid compute sends many
 * requests to one instance, and each render is a whole Chromium plus an
 * encoder, so past the limit the caller is told to retry: its next attempt
 * usually lands on an instance with room.
 */
let running = 0;

function renderLimit(): number {
  return readIntEnv(
    "VIDEO_SEGMENT_CONCURRENCY",
    process.env.NODE_ENV === "production" ? 2 : Infinity,
    { min: 1 },
  );
}

/** A segment running here of an MP4 nobody is waiting for. */
interface AheadSegment {
  film: string;
  stop: (to: "film" | "poster") => void;
}
const aheadHere = new Set<AheadSegment>();

/**
 * Make room for a segment or poster someone is waiting for: a film gets this
 * instance to itself, a poster one place on a full one. A film whose own
 * viewer came while it was being made ahead keeps its places.
 */
async function makeRoom(film: string, poster: boolean) {
  for (const segment of [...aheadHere]) {
    if (poster && running < renderLimit()) return;
    if (segment.film === film || (await isWanted(segment.film))) continue;
    segment.stop(poster ? "poster" : "film");
  }
}

function busyResponse(): Response {
  return Response.json(
    { ok: false, error: "This render instance is busy." },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": "1",
        [SEGMENT_BUSY_HEADER]: "1",
      },
    },
  );
}

/**
 * Render one ~5 s segment of a film, or (format "poster") remake a video's
 * poster. Called only by the render route, server to server, with a signature
 * over the exact job. A segment's answer streams progress as JSON lines and
 * ends with the segment itself; the render stops if the caller goes away.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isVideoExplainerEnabled())
    return jsonErrorResponse("Explainer videos are not enabled.", 404);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonErrorResponse("Invalid segment request.", 400);
  }
  const parsed = segmentJobSchema.safeParse(body);
  if (
    !parsed.success ||
    !verifySegmentJob(parsed.data, request.headers.get("X-Video-Segment") ?? "")
  )
    return jsonErrorResponse("Forbidden.", 403);
  const job = parsed.data;
  const film = filmName({
    owner: job.username,
    repo: job.repo,
    createdAt: job.v,
    format: job.format,
  });
  const ahead = request.headers.has(SEGMENT_AHEAD_HEADER);
  if (!ahead) await makeRoom(film, job.format === "poster");
  if (running >= renderLimit()) return busyResponse();
  running++;
  // A container that is told to stop finishes this first (drain.ts).
  const endWork = beginWork();
  // Diagram layouts wait while a film renders here (render-load.ts), but not
  // for one nobody is waiting for: they then run beside it.
  const endSegment = ahead ? undefined : beginVideoSegment();
  const cancelled = new AbortController();
  let yieldedTo: "film" | "poster" | undefined;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      running--;
      aheadHere.delete(here);
      endSegment?.();
      endWork();
    }
  };
  const here: AheadSegment = {
    film,
    stop(to) {
      yieldedTo = to;
      // Its place is free at once; Chromium and ffmpeg are killed right after.
      release();
      cancelled.abort();
    },
  };
  if (ahead) aheadHere.add(here);
  try {
    const artifact = await readVideoArtifact(job.username, job.repo);
    if (!artifact || artifact.createdAt !== job.v) {
      release();
      return jsonErrorResponse("This video version no longer exists.", 409);
    }
    // Stopped before it began.
    if (yieldedTo) return busyResponse();
    const origin = internalOrigin(request);
    if (job.format === "poster") {
      try {
        return Response.json(
          { stored: await storePoster(artifact, origin) },
          { headers: { "Cache-Control": "no-store" } },
        );
      } finally {
        release();
      }
    }

    const format = job.format;
    const signal = AbortSignal.any([request.signal, cancelled.signal]);
    const frames = job.to - job.from;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let open = true;
        const send = (event: SegmentEvent) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(encodeSegmentEvent(event)));
          } catch {
            open = false;
          }
        };
        // The render hears at once, not when Chromium has gone.
        cancelled.signal.addEventListener("abort", () => {
          if (yieldedTo) send({ type: "yielded", to: yieldedTo });
        });
        let reported = 0;
        try {
          const mp4 = await renderVideoSegment({
            artifact,
            format,
            origin,
            from: job.from,
            to: job.to,
            ...(job.edit ? { edit: job.edit } : {}),
            signal,
            onReady: (sfx) => send({ type: "ready", sfx }),
            onFrame: (done) => {
              // About three updates a second is plenty for a progress bar;
              // the last frame is always reported.
              if (done - reported < 10 && done < frames) return;
              reported = done;
              send({ type: "frames", done });
            },
          });
          send({ type: "done", mp4: mp4.toString("base64") });
        } catch (error) {
          if (!signal.aborted)
            logEvent("error", "video.segment.failed", {
              from: job.from,
              to: job.to,
              error: errorText(error, 300),
              host: await renderHostStats(),
            });
          send({ type: "error" });
        } finally {
          release();
          if (open) {
            open = false;
            try {
              controller.close();
            } catch {
              // The caller cancelled the stream.
            }
          }
        }
      },
      cancel() {
        cancelled.abort();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    release();
    throw error;
  }
}
