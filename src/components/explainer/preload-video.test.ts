// @vitest-environment node
import { preload } from "react-dom";
import { expect, it, vi } from "vitest";
import fixture from "~/features/explainer/__fixtures__/gitdiagram-video.json";
import type { VideoArtifact } from "~/features/explainer/types";
import { preloadVideo } from "./preload-video";

vi.mock("react-dom", { spy: true });

it("starts each versioned narration clip and only the video's own pictures", () => {
  const video = fixture as unknown as VideoArtifact;
  const picture = "/api/video/file?format=picture&id=img1";
  preloadVideo({
    ...video,
    voices: [{ start: 0 }, { start: 5 }],
    plan: {
      ...video.plan,
      images: { img1: picture, img2: "//other.example/file" },
    },
  });
  for (const beat of [0, 1]) {
    expect(preload).toHaveBeenCalledWith(
      `/api/video/audio?username=${video.meta.owner}&repo=${video.meta.repo}&beat=${beat}&v=${encodeURIComponent(video.createdAt)}`,
      { as: "fetch", crossOrigin: "anonymous", fetchPriority: "low" },
    );
  }
  expect(preload).toHaveBeenCalledWith(picture, {
    as: "image",
    fetchPriority: "low",
  });
  expect(preload).toHaveBeenCalledTimes(3);
});
