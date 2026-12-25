import { ENGINE_VERSION } from "./engine";
import type { VideoArtifact } from "./types";

/** A stored file of a repository's video, as served by /api/video/file. */
export type VideoFileFormat = "landscape" | "vertical" | "poster" | "still";

/** Which video a file belongs to: its repository and version (`createdAt`). */
export interface VideoFileVersion {
  owner: string;
  repo: string;
  createdAt: string;
  /** When the poster and still were made; a remade one gets a fresh URL. */
  posterAt?: number | null;
}

/**
 * Where a stored file downloads from. The version pins the exact file, so the
 * URL is immutable; pass `origin` for an absolute URL (link previews).
 */
export function videoFileUrl(
  video: VideoFileVersion,
  format: VideoFileFormat,
  origin = "",
): string {
  const params = new URLSearchParams({
    username: video.owner,
    repo: video.repo,
    format,
    v: video.createdAt,
  });
  if (format === "poster" || format === "still") {
    // Each engine draws its own posters, so a new engine gets new URLs.
    params.set("e", ENGINE_VERSION);
    if (video.posterAt) params.set("p", String(video.posterAt));
  }
  return `${origin}/api/video/file?${params.toString()}`;
}

/** The shareable watch page for a repository's video. */
export function watchPath(username: string, repo: string): string {
  return `/${username.toLowerCase()}/${repo.toLowerCase()}/video`;
}

export function voiceClipUrl(artifact: VideoArtifact, index: number): string {
  const params = new URLSearchParams({
    username: artifact.meta.owner,
    repo: artifact.meta.repo,
    beat: String(index),
    v: artifact.createdAt,
  });
  return `/api/video/audio?${params.toString()}`;
}
