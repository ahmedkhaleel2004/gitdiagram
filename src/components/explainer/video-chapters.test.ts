// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { VideoArtifact } from "~/features/explainer/types";
import { videoScenes } from "./video-chapters";

const video = (
  beats: Array<{ scene: string; narration: string; start: number }>,
) =>
  ({
    plan: {
      beats: beats.map(({ scene, narration }) => ({ scene, narration })),
    },
    timing: {
      beats: beats.map(({ start }) => ({ start, end: start + 2, words: [] })),
    },
  }) as unknown as VideoArtifact;

describe("videoScenes", () => {
  it("names each scene by its first line, from where it starts", () => {
    expect(
      videoScenes(
        video([
          { scene: "1", narration: "You write a function,", start: 0.4 },
          { scene: "1", narration: "and hope.", start: 3 },
          { scene: "2", narration: "Declare the types.", start: 11.5 },
        ]),
      ),
    ).toEqual([
      { start: 0.4, line: "You write a function…" },
      { start: 11.5, line: "Declare the types." },
    ]);
  });
});
