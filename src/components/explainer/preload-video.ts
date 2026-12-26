import { preload } from "react-dom";
import { voiceClipUrl } from "~/features/explainer/file-url";
import type { VideoArtifact } from "~/features/explainer/types";

/** Start the large files while the stage builds. Keep the page and stage
 * scripts ahead of them, especially on a slow connection. */
export function preloadVideo(video: VideoArtifact) {
  video.voices.forEach((_, index) => {
    preload(voiceClipUrl(video, index), {
      as: "fetch",
      crossOrigin: "anonymous",
      fetchPriority: "low",
    });
  });
  for (const src of Object.values(video.plan.images ?? {})) {
    if (src.startsWith("/api/video/file?"))
      preload(src, { as: "image", fetchPriority: "low" });
  }
}
