import { after } from "next/server";
import { z } from "zod";

import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { getClientIp } from "~/server/http/client-ip";
import { errorText, logEvent } from "~/server/log";
import {
  jsonErrorResponse,
  NO_STORE_RESPONSE_HEADERS,
  parseSameOriginJsonRequest,
} from "~/server/http/same-origin-json";
import { emitLiveEvent } from "~/server/admin/live-events";
import { beginWork } from "~/server/drain";
import { refreshVideoPages } from "~/server/explainer/cache";
import { openRun, reapOrphanedRuns } from "~/server/explainer/run-journal";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import {
  isTrustedVideoCaller,
  renderLockName,
  reserveRenderSlot,
  renderLimitMessage,
  tryVideoLock,
  type Reservation,
} from "~/server/explainer/limits";
import { untilAborted } from "~/server/explainer/ffmpeg";
import {
  admitRenderAhead,
  filmName,
  isSiteRequest,
  markWanted,
  RENDER_LOCK_MS,
} from "~/server/explainer/render-ahead";
import {
  internalOrigin,
  segmentOrigin,
} from "~/server/explainer/render-origin";
import {
  gaveWay,
  isStaleRender,
  remakePosterRemotely,
  RENDER_TOTAL_DEADLINE_MS,
  renderMp4InSegments,
} from "~/server/explainer/segments";
import {
  hasRender,
  readVideoArtifact,
  writeRender,
} from "~/server/explainer/store";
import {
  readVisitor,
  withVisitorCookie,
  type Visitor,
} from "~/server/explainer/visitor";
import type { VideoRenderEvent } from "~/features/explainer/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

const requestSchema = z.strictObject({
  username: githubUsernameSchema,
  repo: githubRepoSchema,
  // "poster" (re)makes the link-preview still; operator only.
  format: z.enum(["landscape", "vertical", "poster"]),
  // The version (createdAt) of the video the viewer has open. Optional so a
  // tab loaded before this field existed, or the operator's poster call,
  // still works.
  v: z.iso.datetime().optional(),
  // The site itself (CRON_SECRET), for a new video nobody has asked the MP4
  // of yet (render-ahead.ts).
  ahead: z.literal(true).optional(),
});

const STALE_MESSAGE =
  "This video was just updated. Reload the page to get the new one.";

const EVENT_STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff",
};

interface Watcher {
  send(event: VideoRenderEvent): void;
  close(): void;
  /** Its own press started this render, rather than finding it running. */
  own: boolean;
}

/** An MP4 being made in this process, and who is following it. */
interface Rendering {
  /** Made before anyone asked, and still nobody is waiting for it. */
  ahead: boolean;
  /** Set once it has failed: a new viewer starts their own instead. */
  over: boolean;
  last: VideoRenderEvent | null;
  watchers: Set<Watcher>;
  /** Settles once its locks are free. */
  ended: Promise<void>;
}

/**
 * By film and format. The router sends every request for one MP4 to the same
 * instance, so whoever presses while it is being made finds it here and
 * follows its progress. (Elsewhere, as during a deploy, the film's lock turns
 * them away and the page asks again until the file is there.)
 */
const renderings = new Map<string, Rendering>();

/**
 * Films whose last render here failed. Someone who only followed that one is
 * let go without the error, so their page asks again and makes its own; when
 * the next one fails too, everyone is told.
 */
const failedOnce = new Set<string>();

/** The progress of a render, from where it is now to its end. */
function follow(rendering: Rendering, own: boolean): Response {
  const encoder = new TextEncoder();
  let watcher: Watcher;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      watcher = {
        own,
        send(event) {
          if (!open) return;
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          } catch {
            open = false;
          }
        },
        close() {
          if (!open) return;
          open = false;
          controller.close();
        },
      };
      if (rendering.last) watcher.send(rendering.last);
      // Stored a moment ago; its watchers have been let go already.
      if (rendering.last?.status === "complete") watcher.close();
      else rendering.watchers.add(watcher);
    },
    cancel() {
      rendering.watchers.delete(watcher);
    },
  });
  return new Response(stream, { headers: EVENT_STREAM_HEADERS });
}

/**
 * Make a video's MP4 once, then serve the stored file forever. The response is
 * a progress stream that ends with "complete" once the file is downloadable at
 * /api/video/file.
 */
export async function POST(request: Request): Promise<Response> {
  const visitor = readVisitor(request);
  return withVisitorCookie(await render(request, visitor), visitor);
}

async function render(request: Request, visitor: Visitor): Promise<Response> {
  if (!isVideoExplainerEnabled())
    return jsonErrorResponse("Explainer videos are not enabled.", 404);
  const parsed = await parseSameOriginJsonRequest(request, {
    schema: requestSchema,
    maxBytes: 1024,
    crossOriginError: "Video downloads must come from GitDiagram.",
  });
  if (!parsed.success) return parsed.response;
  const { username, repo, format, v } = parsed.data;
  const ahead = parsed.data.ahead === true;
  if (ahead && (format !== "landscape" || !isSiteRequest(request)))
    return jsonErrorResponse("Forbidden.", 403);
  const artifact = await readVideoArtifact(username, repo);
  if (!artifact) return jsonErrorResponse("This video does not exist.", 404);
  // The viewer has an older version open: its MP4 would not match what they
  // watched, and its files are on their way out.
  if (v && v !== artifact.createdAt)
    return Response.json(
      { ok: false, error: STALE_MESSAGE, stale: true },
      { status: 409, headers: NO_STORE_RESPONSE_HEADERS },
    );
  const events = (list: VideoRenderEvent[]) =>
    new Response(list.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    });
  if (format === "poster") {
    if (!(await isTrustedVideoCaller(request)))
      return jsonErrorResponse("Forbidden.", 403);
    // Rendered on a render instance, so this route never ships Chromium.
    const stored = await remakePosterRemotely(artifact, segmentOrigin(request));
    // The new poster has a new URL; point the pages that show it there.
    if (stored) await refreshVideoPages(username, repo);
    return events([
      stored
        ? { status: "complete" }
        : { status: "error", error: "The poster could not be rendered." },
    ]);
  }
  const name = format === "vertical" ? "vertical.mp4" : "landscape.mp4";
  if (await hasRender(artifact, name)) return events([{ status: "complete" }]);
  const film = filmName({
    ...artifact.meta,
    createdAt: artifact.createdAt,
    format,
  });
  const running = renderings.get(film);
  if (running && !ahead) {
    if (!running.over) {
      // Someone is waiting now, so it no longer gives way to other films.
      if (running.ahead) {
        running.ahead = false;
        void markWanted(film);
      }
      return follow(running, false);
    }
    await running.ended;
  }

  let reservation: Reservation | null = null;
  let releaseLock: (() => Promise<void>) | null = null;
  // An MP4 made ahead is not started, for a reason worth a log line.
  const skipped = (reason: string) => {
    logEvent("info", "video.render.ahead_skipped", {
      repository: artifact.repository,
      reason,
    });
    return Response.json(
      { ok: true, started: false, reason },
      { headers: NO_STORE_RESPONSE_HEADERS },
    );
  };
  try {
    if (ahead) {
      const admission = await admitRenderAhead(artifact);
      if (!admission.ok) return skipped(admission.reason);
      releaseLock = admission.release;
      if (await hasRender(artifact, name)) {
        await releaseLock();
        return skipped("already made");
      }
    } else if (process.env.NODE_ENV === "production") {
      // A render that died mid-way gives back its place before this one
      // asks for its own.
      await reapOrphanedRuns();
      releaseLock = await tryVideoLock(
        renderLockName(artifact, format),
        RENDER_LOCK_MS,
      );
      if (!releaseLock)
        return jsonErrorResponse(
          "This MP4 is being made right now. Try again in a minute or two.",
          409,
        );
      // Another render may have stored it between the first check and the lock.
      if (await hasRender(artifact, name)) {
        await releaseLock();
        return events([{ status: "complete" }]);
      }
    }
    // One made ahead uses up nobody's downloads; it has a cap of its own.
    if (!ahead && !(await isTrustedVideoCaller(request))) {
      reservation = await reserveRenderSlot({
        visitorId: visitor.id,
        clientIp: getClientIp(request),
      });
      if (!reservation.ok) {
        await releaseLock?.();
        return jsonErrorResponse(renderLimitMessage(reservation.reason), 429);
      }
    }
  } catch (error) {
    if (reservation?.ok) await reservation.refund();
    await releaseLock?.();
    if (ahead) return skipped(errorText(error));
    logEvent("error", "video.render.admission_failed", {
      repository: artifact.repository,
      format,
      error: errorText(error),
    });
    return jsonErrorResponse(
      "Downloads are unavailable right now. Try again soon.",
      503,
    );
  }

  const origin = internalOrigin(request);
  // One deadline for the whole render, storing included, inside maxDuration.
  const deadline = AbortSignal.timeout(RENDER_TOTAL_DEADLINE_MS);
  // Once a segment request has gone out, Chromium and ffmpeg are running on
  // our side. From then on a failure keeps its place in the budget, so a
  // video that keeps failing (even at the very end, storing the file) cannot
  // be rendered over and over for free.
  let computeStarted = false;
  const refundIfUnspent = async () => {
    if (reservation?.ok && !computeStarted) await reservation.refund();
  };
  let landscapeStored = false;
  const started = Date.now();
  const jobId = `render:${artifact.repository}:${format}:${started}`;
  // If this server is killed mid-render nothing below runs; the journal is
  // how the reservation is given back and the loss reported.
  const journal = openRun({
    kind: "render",
    repository: artifact.repository,
    format,
    refund: reservation?.ok ? reservation.keys : [],
    jobId,
  });
  let ended = () => {};
  const rendering: Rendering = {
    ahead,
    over: false,
    last: null,
    watchers: new Set(),
    ended: new Promise((resolve) => (ended = resolve)),
  };
  const send = (event: VideoRenderEvent) => {
    rendering.last = event;
    for (const watcher of rendering.watchers) watcher.send(event);
  };
  let outcome: "complete" | "error" | "stopped" = "error";
  let failure: string | undefined;
  void emitLiveEvent({
    kind: "render.started",
    repo: artifact.repository,
    format,
    ahead,
    job: {
      id: jobId,
      state: "start",
      label: `${artifact.repository} (${format} MP4${ahead ? ", made ahead" : ""})`,
    },
  });
  // The video was regenerated while this rendered, so its file would not
  // be kept. Only the operator regenerates, so the viewer gets their
  // place in the budget back.
  const superseded = async () => {
    rendering.over = true;
    logEvent("info", "video.render.superseded", {
      repository: artifact.repository,
      format,
    });
    send({ status: "error", error: STALE_MESSAGE });
    if (reservation?.ok) await reservation.refund();
  };
  let last = "";
  const make = () =>
    renderMp4InSegments({
      artifact,
      format,
      origin,
      segmentOrigin: segmentOrigin(request),
      signal: deadline,
      ahead: () => rendering.ahead,
      onStarted: () => {
        computeStarted = true;
      },
      onProgress: ({ fraction, step }) => {
        const percent = Math.floor(fraction * 100);
        if (`${step}:${percent}` === last) return;
        last = `${step}:${percent}`;
        send({ status: "rendering", progress: percent / 100, step });
      },
    });
  const job = make()
    .catch((error: unknown) => {
      // It stopped or failed as a viewer began to follow it. Theirs would
      // have been a fresh render, so this once it starts over for them.
      if (!ahead || rendering.ahead || isStaleRender(error)) throw error;
      logEvent("warn", "video.render.restarted", {
        repository: artifact.repository,
        format,
        error: errorText(error, 300),
      });
      if (!gaveWay(error)) failedOnce.add(film);
      return make();
    })
    .then(async (mp4) => {
      // A regenerated video replaced this one while it rendered: its
      // folder is no longer current, so the file is not kept. (If the
      // check itself fails, keeping a finished MP4 is the better bet.)
      const current = await readVideoArtifact(username, repo).catch(
        () => artifact,
      );
      if (current?.createdAt !== artifact.createdAt) {
        await superseded();
        return;
      }
      await untilAborted(writeRender(artifact, name, mp4), deadline);
      landscapeStored = format === "landscape";
      logEvent("info", "video.render.stored", {
        repository: artifact.repository,
        format,
        bytes: mp4.byteLength,
        ms: Date.now() - started,
        ...(ahead ? { ahead } : {}),
      });
      outcome = "complete";
      failedOnce.delete(film);
      send({ status: "complete" });
    })
    .catch(async (error: unknown) => {
      // A segment found the video replaced while it rendered.
      if (isStaleRender(error)) return superseded();
      rendering.over = true;
      if (gaveWay(error)) {
        outcome = "stopped";
        logEvent("info", "video.render.gave_way", {
          repository: artifact.repository,
          ms: Date.now() - started,
          reason: errorText(error),
        });
        return;
      }
      failure = errorText(error, 300);
      logEvent("error", "video.render.failed", {
        repository: artifact.repository,
        format,
        computeStarted,
        ...(ahead ? { ahead } : {}),
        error: errorText(error, 300),
      });
      // Forgotten again on the second failure in a row.
      if (!failedOnce.delete(film)) {
        failedOnce.add(film);
        for (const watcher of rendering.watchers)
          if (!watcher.own) watcher.close();
      }
      send({
        status: "error",
        error: "The MP4 could not be made. Try again.",
      });
      await refundIfUnspent();
    })
    .finally(async () => {
      for (const watcher of rendering.watchers) watcher.close();
      await releaseLock?.();
      if (renderings.get(film) === rendering) renderings.delete(film);
      ended();
      await journal.close(outcome, failure);
      await emitLiveEvent({
        kind: "render.finished",
        repo: artifact.repository,
        format,
        ahead,
        outcome,
        ms: Date.now() - started,
        job: { id: jobId, state: "end" },
      });
    });
  renderings.set(film, rendering);
  // A render finishes and is stored even if the viewer leaves, and before a
  // container that is told to stop exits (drain.ts).
  // The watch page's link preview and search data name the landscape MP4, so a
  // new one refreshes it: here, once the viewer has their answer, and still
  // counted as work, so the container does not stop before the site is told.
  const endWork = beginWork();
  after(() =>
    job
      .finally(() =>
        landscapeStored ? refreshVideoPages(username, repo) : undefined,
      )
      .finally(endWork),
  );

  // The site only needs to know that it is on its way.
  return ahead
    ? Response.json(
        { ok: true, started: true },
        { status: 202, headers: NO_STORE_RESPONSE_HEADERS },
      )
    : follow(rendering, true);
}
