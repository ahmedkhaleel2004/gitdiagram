import "server-only";

import { timingSafeEqual } from "node:crypto";
import type { VideoArtifact } from "~/features/explainer/types";
import { readAdmissionControls } from "~/server/admin/controls";
import {
  renderLockName,
  takeRenderAhead,
  tryVideoLock,
} from "~/server/explainer/limits";
import { rendersRunning } from "~/server/explainer/run-journal";
import { errorText, logEvent } from "~/server/log";
import { upstashCommand } from "~/server/storage/upstash";

// The landscape MP4 of a new video, made before anyone asks for it, so a
// press on Download finds it stored. Nobody is waiting for it, so it comes
// after everything else the render containers do: it starts only while no
// other MP4 is being made, one at a time across the site and up to a daily
// cap, and it gives way as soon as a visitor's film needs the machines
// (SEGMENT_AHEAD_HEADER in segments.ts). Skipped, stopped or failed, it is
// not tried again: the press then makes the MP4, as it always has.

/** The whole ask: a container may have to wake (about 5 s) to answer it. */
const ASK_TIMEOUT_MS = 30_000;
/**
 * If the container making it is killed, the film is free for a press this
 * soon, not after a usual lock's 45 s. That is safe: there is no budget
 * place to settle first, and should its holder only have been out of touch,
 * two renders store the same file under the same name.
 */
const FILM_LEASE_MS = 10_000;
/** As long as any render may take (the render route's own lock). */
export const RENDER_LOCK_MS = 14 * 60_000;

const bearer = () => {
  const secret = process.env.CRON_SECRET?.trim();
  return secret ? `Bearer ${secret}` : null;
};

/** Whether the site itself asked, with CRON_SECRET. */
export function isSiteRequest(request: Request): boolean {
  const expected = bearer();
  if (!expected) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/**
 * Ask the render route (at `origin`, see segmentOrigin) to make a new
 * video's landscape MP4. It answers as soon as it has decided, so nothing
 * here waits for the render. Never throws; a failed ask is one log line.
 */
export async function askForRenderAhead(
  artifact: VideoArtifact,
  origin: string,
): Promise<void> {
  const { repository } = artifact;
  try {
    // Off in the dashboard: no container is woken to say so.
    if (!(await readAdmissionControls()).mp4sAhead) return;
    const authorization = bearer();
    if (!authorization) throw new Error("CRON_SECRET is not set.");
    const response = await fetch(`${origin}/api/video/render`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Authorization: authorization,
      },
      body: JSON.stringify({
        username: artifact.meta.owner,
        repo: artifact.meta.repo,
        format: "landscape",
        v: artifact.createdAt,
        ahead: true,
      }),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error(`status ${response.status}`);
  } catch (error) {
    logEvent("warn", "video.render.ahead_ask_failed", {
      repository,
      error: errorText(error),
    });
  }
}

/** Names one MP4 of one version of a video, whatever case it was asked in. */
export const filmName = (video: {
  owner: string;
  repo: string;
  createdAt: string;
  format: string;
}) =>
  `${video.owner}/${video.repo}:${video.createdAt}:${video.format}`.toLowerCase();

const wantedKey = (film: string) => `video:v1:render-wanted:${film}`;

/**
 * A viewer now waits for a film being made ahead. The segments it already
 * has on other instances were sent as ones nobody waits for, so those
 * instances look here before they stop one. Best effort: without it the film
 * draws those few seconds again.
 */
export async function markWanted(film: string): Promise<void> {
  try {
    await upstashCommand(["SET", wantedKey(film), "1", "EX", 900]);
  } catch (error) {
    logEvent("warn", "video.render.wanted_failed", { error: errorText(error) });
  }
}

export async function isWanted(film: string): Promise<boolean> {
  try {
    return (await upstashCommand<number>(["EXISTS", wantedKey(film)])) === 1;
  } catch {
    return false;
  }
}

export type AheadAdmission =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; reason: "another ahead" | "busy" | "daily cap" | "taken" };

/**
 * Whether an MP4 nobody asked for may be made now, and if so the locks it
 * holds. The film's own lock comes last, so a visitor who presses while this
 * is being decided is never told the MP4 is being made when it then is not.
 * Throws when Redis cannot say.
 */
export async function admitRenderAhead(
  artifact: VideoArtifact,
): Promise<AheadAdmission> {
  const releaseTurn = await tryVideoLock("render-ahead", RENDER_LOCK_MS);
  if (!releaseTurn) return { ok: false, reason: "another ahead" };
  let admitted = false;
  try {
    if ((await rendersRunning()) > 0) return { ok: false, reason: "busy" };
    if (!(await takeRenderAhead())) return { ok: false, reason: "daily cap" };
    const releaseFilm = await tryVideoLock(
      renderLockName(artifact, "landscape"),
      RENDER_LOCK_MS,
      FILM_LEASE_MS,
    );
    if (!releaseFilm) return { ok: false, reason: "taken" };
    admitted = true;
    return {
      ok: true,
      release: async () => {
        await releaseFilm();
        await releaseTurn();
      },
    };
  } finally {
    if (!admitted) await releaseTurn();
  }
}
