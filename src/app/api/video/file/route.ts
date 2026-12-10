import { z } from "zod";

import {
  githubRepoSchema,
  githubUsernameSchema,
} from "~/server/generate/types";
import { PICTURE_ID } from "~/features/explainer/types";
import { jsonErrorResponse } from "~/server/http/same-origin-json";
import { videoResponseTag } from "~/server/explainer/cache";
import { isVideoExplainerEnabled } from "~/server/explainer/config";
import { probePicture } from "~/server/explainer/readme-images";
import {
  hasRender,
  hasVideoArtifact,
  readPicture,
  readRender,
  readVideoArtifact,
  renderDownloadUrl,
  type RenderName,
} from "~/server/explainer/store";
import { logEvent } from "~/server/log";
import { recordAgentFetch } from "~/server/visibility/agent-fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const querySchema = z.object({
  username: githubUsernameSchema,
  repo: githubRepoSchema,
  format: z.enum(["landscape", "vertical", "poster", "still", "picture"]),
  // A README picture the film shows (format "picture").
  id: z.string().regex(PICTURE_ID).optional(),
  // The video's createdAt: renders live under their video's version folder.
  // Only a poster may leave it out, for the latest video's poster (a README
  // picture that must keep working when the video is made again).
  v: z.iso.datetime().optional(),
  // When a poster or still was made. A remake keeps the file's name, so this
  // is what gives it a new URL.
  p: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  // The engine that drew a poster or still: a new engine gets new URLs.
  e: z
    .string()
    .regex(/^\d{1,4}$/)
    .optional(),
});

/**
 * An older engine's poster or still, served while the current engine has
 * not drawn this one yet. Its URL names the current engine, so it must not
 * be kept: a day at the edge kept old pictures under new URLs long after the
 * new ones were drawn. Logged, so a missing backfill shows.
 */
const FALLBACK_CACHE = "public, max-age=60, s-maxage=300";

function logFallback(username: string, repo: string, name: RenderName) {
  logEvent("warn", "video.render_fallback", {
    repository: `${username}/${repo}`.toLowerCase(),
    file: name,
  });
}

const FILES: Record<"landscape" | "vertical" | "poster" | "still", RenderName> =
  {
    landscape: "landscape.mp4",
    vertical: "vertical.mp4",
    poster: "poster.jpg",
    still: "still.jpg",
  };

/**
 * A stored render. Posters stream (they are small and feed link previews);
 * MP4s redirect to a short-lived signed R2 URL so large files never pass
 * through a function.
 */
export async function GET(request: Request): Promise<Response> {
  void recordAgentFetch(request.headers.get("user-agent"), "video-file");
  if (!isVideoExplainerEnabled())
    return jsonErrorResponse("Explainer videos are not enabled.", 404);
  const url = new URL(request.url);
  const parsed = querySchema.safeParse(
    Object.fromEntries(url.searchParams.entries()),
  );
  if (!parsed.success) return jsonErrorResponse("Invalid file request.", 400);
  const { username, repo, format, v, p, id } = parsed.data;
  const latest = !v;
  if (latest && format !== "poster")
    return jsonErrorResponse("Invalid file request.", 400);
  if (format === "picture") {
    // Named by the video version, so the bytes behind a URL never change.
    const body = id && v ? await readPicture(username, repo, v, id) : null;
    // Its type comes from its own bytes, checked when it was stored.
    const picture = body && probePicture(body);
    if (!body || !picture)
      return jsonErrorResponse("This picture does not exist.", 404);
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": picture.type,
        "Cache-Control":
          "public, max-age=31536000, s-maxage=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  const name = FILES[format];
  const mp4 = format === "landscape" || format === "vertical";
  const missing = () =>
    jsonErrorResponse("This file has not been made yet.", 404);

  // Versioned stills and posters already carry the exact folder timestamp `v`
  // in their URL: run an exact artifact existence check (HeadObject) in
  // parallel with reading the render so deleted videos still 404 without
  // paying a second sequential R2 round trip or downloading artifact JSON.
  if (!mp4 && v) {
    const [exists, stored] = await Promise.all([
      hasVideoArtifact(username, repo),
      readRender({ createdAt: v, meta: { owner: username, repo } }, name),
    ]);
    if (!exists) return jsonErrorResponse("This video does not exist.", 404);
    if (!stored) return missing();
    const { body, current } = stored;
    if (!current) logFallback(username, repo, name);
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": !current
          ? FALLBACK_CACHE
          : p
            ? // The URL names the video version and when the poster was made,
              // so its bytes never change.
              "public, max-age=31536000, s-maxage=31536000, immutable"
            : // Without a stamp a remade poster would reuse this URL.
              "public, max-age=3600, s-maxage=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const artifact = await readVideoArtifact(username, repo);
  if (!artifact) return jsonErrorResponse("This video does not exist.", 404);
  const version = { ...artifact, createdAt: v ?? artifact.createdAt };
  const filename = `${artifact.meta.owner}-${artifact.meta.repo}-explained${format === "vertical" ? "-vertical" : ""}.mp4`;

  if (mp4) {
    const signed = await renderDownloadUrl(version, name, filename);
    if (signed) {
      // A signed URL for a file that is not there lands on R2's XML error.
      if (!(await hasRender(version, name))) return missing();
      return new Response(null, {
        status: 302,
        headers: { Location: signed, "Cache-Control": "no-store" },
      });
    }
  }
  const stored = await readRender(version, name);
  if (!stored) return missing();
  const { body, current } = stored;
  if (!current) logFallback(username, repo, name);
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": mp4 ? "video/mp4" : "image/jpeg",
      ...(mp4
        ? { "Content-Disposition": `attachment; filename="${filename}"` }
        : {}),
      "Cache-Control": mp4
        ? // Only local storage streams MP4s, and its URL does not name the
          // engine that drew the file.
          "no-store"
        : !current
          ? FALLBACK_CACHE
          : latest
            ? // Whichever video is current; a new one purges the CDN's copy.
              "public, max-age=3600, s-maxage=86400"
            : p
              ? // The URL names the video version and when the poster was
                // made, so its bytes never change.
                "public, max-age=31536000, s-maxage=31536000, immutable"
              : // Without a stamp a remade poster would reuse this URL.
                "public, max-age=3600, s-maxage=86400",
      ...(latest
        ? { "Vercel-Cache-Tag": videoResponseTag(username, repo) }
        : {}),
      "X-Content-Type-Options": "nosniff",
    },
  });
}
