// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { ReelWatchTracker, WatchTracker } from "./watch-analytics";

const track = (duration = 60) => {
  const report = vi.fn();
  return { tracker: new WatchTracker(duration, report), report };
};

/** Plays from `from` to `to` in 1/60 s frames. */
function playThrough(tracker: WatchTracker, from: number, to: number) {
  tracker.play(from);
  for (let time = from; time <= to; time += 1 / 60) tracker.frame(time);
  tracker.frame(to);
}

describe("WatchTracker", () => {
  it("reports the first play once and each share of the film watched", () => {
    const { tracker, report } = track();
    playThrough(tracker, 0, 20);
    tracker.pause();
    playThrough(tracker, 20, 60);
    expect(report.mock.calls).toEqual([
      ["video_started"],
      ["video_progress", { percent: 25 }],
      ["video_progress", { percent: 50 }],
      ["video_progress", { percent: 75 }],
      ["video_progress", { percent: 100 }],
    ]);
  });

  it("never counts a seek as watching", () => {
    const { tracker, report } = track();
    playThrough(tracker, 0, 5);
    // A seek pauses the count, then plays on from the new place.
    tracker.pause();
    playThrough(tracker, 55, 60);
    // A jump that races the restart is left out too.
    tracker.frame(30);
    tracker.frame(59);
    expect(report.mock.calls).toEqual([["video_started"]]);
  });

  it("counts a replay toward the same milestones only once", () => {
    const { tracker, report } = track(10);
    playThrough(tracker, 0, 10);
    tracker.pause();
    playThrough(tracker, 0, 10);
    expect(
      report.mock.calls.filter(([event]) => event === "video_progress"),
    ).toHaveLength(4);
  });
});

describe("ReelWatchTracker", () => {
  it("qualifies by visible wall time, then counts each milestone once across sound and loops", () => {
    const report = vi.fn();
    const tracker = new ReelWatchTracker(20, report);
    for (let i = 0; i < 8; i++) tracker.frame(i / 2, i * 250, false);
    expect(report).not.toHaveBeenCalled();
    tracker.frame(4, 2000, false);
    tracker.pause();
    for (let i = 0; i <= 72; i++)
      tracker.frame((4 + i / 2) % 20, 3000 + i * 500, true);
    expect(report.mock.calls).toEqual([
      ["reel_viewed", { playback: "silent_autoplay" }],
      ...[25, 50, 75, 100].map((percent) => [
        "reel_progress",
        { percent, playback: "sound_unlocked" },
      ]),
    ]);
  });

  it("excludes stalls, pauses and gaps between frames", () => {
    const report = vi.fn();
    const tracker = new ReelWatchTracker(60, report);
    tracker.frame(0, 0, false);
    tracker.frame(0.5, 500, false);
    tracker.frame(0.5, 1500, false);
    tracker.frame(1, 5500, false);
    tracker.pause();
    tracker.frame(1.5, 6200, true);
    tracker.frame(2, 6700, true);
    expect(report).not.toHaveBeenCalled();
    tracker.frame(3, 7700, true);
    expect(report).toHaveBeenCalledExactlyOnceWith("reel_viewed", {
      playback: "sound_unlocked",
    });
  });
});
