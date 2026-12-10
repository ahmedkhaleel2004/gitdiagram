import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { beginVideoSegment, videoSegmentsRunning } from "./render-load";

describe("video segments running here", () => {
  it("counts each segment until it ends, once", () => {
    const before = videoSegmentsRunning();
    const end = beginVideoSegment();
    expect(videoSegmentsRunning()).toBe(before + 1);
    end();
    end();
    expect(videoSegmentsRunning()).toBe(before);
  });
});
