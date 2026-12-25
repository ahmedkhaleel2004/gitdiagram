import { z } from "zod";

import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { jsonErrorResponse } from "~/server/http/same-origin-json";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { readVoiceClip } from "~/server/explainer/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const querySchema = z.object({
  username: githubUsernameSchema,
  repo: githubRepoSchema,
  // The index of the narration clip in the artifact's `voices`. The name is
  // from when every beat had its own clip; videos now have one take (always
  // 0), but older videos still ask for one clip per scene, so it stays.
  beat: z.coerce.number().int().min(0).max(31),
  // The video's createdAt: clips live under their video's version folder.
  v: z.iso.datetime(),
});

export async function GET(request: Request): Promise<Response> {
  if (!isVideoExplainerEnabled())
    return jsonErrorResponse("Explainer videos are not enabled.", 404);
  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    username: url.searchParams.get("username"),
    repo: url.searchParams.get("repo"),
    beat: url.searchParams.get("beat"),
    v: url.searchParams.get("v"),
  });
  if (!parsed.success)
    return jsonErrorResponse("Invalid narration request.", 400);
  const clip = await readVoiceClip(
    parsed.data.username,
    parsed.data.repo,
    parsed.data.v,
    parsed.data.beat,
  );
  if (!clip) return jsonErrorResponse("Narration not found.", 404);
  // A player whose download broke asks for the rest, "bytes=N-". The edge
  // sends these here, past its cache. Any other kind of range gets it all.
  const from = /^bytes=(\d{1,12})-$/.exec(request.headers.get("range") ?? "");
  const start = from ? Number(from[1]) : 0;
  if (from && start >= clip.length)
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${clip.length}`,
        "Cache-Control": "no-store",
      },
    });
  return new Response(new Uint8Array(clip.subarray(start)), {
    status: from ? 206 : 200,
    headers: {
      ...(from && {
        "Content-Range": `bytes ${start}-${clip.length - 1}/${clip.length}`,
      }),
      "Content-Type": "audio/mpeg",
      // A clip URL names its video version, so its bytes never change and
      // the CDN and browsers can keep it forever.
      "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
