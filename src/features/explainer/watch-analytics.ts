import type { VideoArtifact } from "./types";
import { captureAnalyticsEvent } from "~/lib/analytics-client";

type Properties = Record<string, boolean | number | string | null>;

// Shares of the film actually played. 100 allows for the last frame or two a
// loop can miss before the end.
const MILESTONES = [25, 50, 75, 100] as const;
const COMPLETE_SHARE = 0.97;
// A bigger step between two frames is left out: a seek racing a restart, or
// a background tab. That can only undercount, never inflate, what was watched.
const MAX_STEP_SECONDS = 1;

/** What every video event carries, so films and prompt versions compare. */
function videoProperties(artifact: VideoArtifact): Properties {
  return {
    video_repo: artifact.repository,
    video_created_at: artifact.createdAt,
    video_model: artifact.stats.model,
    video_duration: Math.round(artifact.timing.DURATION),
  };
}

/** Reports a video event; never throws into the player it is called from. */
export function captureVideoEvent(
  name: string,
  artifact: VideoArtifact,
  extra?: Properties,
) {
  try {
    captureAnalyticsEvent(name, { ...videoProperties(artifact), ...extra });
  } catch (error) {
    console.error("Video analytics failed", error);
  }
}

/**
 * Counts the seconds of a film actually played and reports
 * each share watched, once per player load. A seek calls `pause` first (then
 * `play` from the new time), so the jump is not counted.
 */
class WatchProgress {
  private watched = 0;
  private last: number | null = null;
  private reached = 0;

  constructor(
    private readonly duration: number,
    private readonly milestone: (percent: number) => void,
  ) {}

  protected start(time: number) {
    this.last = time;
  }

  /** Playback stopped; the next frame is not a continuation. */
  pause() {
    this.last = null;
  }

  /** A playing frame at `time` on the film's clock. */
  frame(time: number) {
    if (this.last !== null) {
      const step = time - this.last;
      if (step > 0 && step <= MAX_STEP_SECONDS) this.watched += step;
    }
    this.last = time;
    const share = this.duration > 0 ? this.watched / this.duration : 0;
    for (const milestone of MILESTONES) {
      if (milestone <= this.reached) continue;
      const needed = milestone === 100 ? COMPLETE_SHARE : milestone / 100;
      if (share < needed) break;
      this.reached = milestone;
      this.milestone(milestone);
    }
  }
}

type Report = (event: string, extra?: Properties) => void;

export class WatchTracker extends WatchProgress {
  private started = false;
  constructor(
    duration: number,
    private readonly report: Report,
  ) {
    super(duration, (percent) => report("video_progress", { percent }));
  }

  play(time: number) {
    this.start(time);
    if (this.started) return;
    this.started = true;
    this.report("video_started");
  }
}

/** A visible reel has its own series. Unlocking sound keeps the old
 * video_started series intact and doesn't reset visible watch time. */
export class ReelWatchTracker {
  private progress: WatchProgress;
  private last: { time: number; now: number } | null = null;
  private seconds = 0;
  private viewed = false;
  private playback = "silent_autoplay";

  constructor(
    duration: number,
    private readonly report: Report,
  ) {
    this.progress = new WatchProgress(duration, (percent) =>
      report("reel_progress", { percent, playback: this.playback }),
    );
  }

  pause() {
    this.last = null;
    this.progress.pause();
  }

  frame(time: number, now: number, soundClock: boolean) {
    const previous = this.last;
    this.last = { time, now };
    this.playback = soundClock ? "sound_unlocked" : "silent_autoplay";
    if (previous) {
      const elapsed = (now - previous.now) / 1000;
      const step = time - previous.time;
      if (
        elapsed > 0 &&
        elapsed <= MAX_STEP_SECONDS &&
        step > 0 &&
        step <= MAX_STEP_SECONDS
      ) {
        this.seconds += elapsed;
        if (!this.viewed && this.seconds >= 2) {
          this.viewed = true;
          this.report("reel_viewed", { playback: this.playback });
        }
      } else this.progress.pause();
    }
    this.progress.frame(time);
  }
}
