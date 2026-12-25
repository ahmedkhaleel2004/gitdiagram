"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { ActivityMark } from "~/components/generation/activity-mark";
import { ExplainerAudio, type SfxCue } from "~/features/explainer/audio-mixer";
import { STAGE_PATH } from "~/features/explainer/engine";
import { reelOutput } from "~/features/explainer/reels";
import type { VideoArtifact } from "~/features/explainer/types";
import {
  captureVideoEvent,
  WatchTracker,
  ReelWatchTracker,
} from "~/features/explainer/watch-analytics";
import { preloadVideo } from "../preload-video";
import styles from "./reels.module.css";

type StageMessage =
  | { type: "stage-ready" }
  | { type: "ready"; duration: number; sfx: SfxCue[]; rest: number }
  | { type: "error"; message: string };

/** How much of each edge the page's own buttons and text cover (CSS pixels). */
export interface ReelInsets {
  top: number;
  bottom: number;
  right: number;
}

/** How far into a reel its first scene has drawn enough to replace the still. */
const PAINTED_AFTER_S = 0.45;
/** Pressing and holding a side of a reel plays it this fast. */
export const REEL_HOLD_SPEED = 2;

/**
 * One reel: the scene engine in its tall layout, with the narration mixed
 * into the feed's shared output. Plays while `playing`, loops at the end, and
 * goes back to its start once it leaves the screen. Without sound (`audible`
 * false: the feed has not been tapped yet) it plays silently on the page's
 * own clock; with sound the picture follows the narration's clock, from the
 * same moment. The stage stays hidden over the reel's still until its first
 * scene has drawn, so a reel never shows an empty frame.
 */
export function ReelStage({
  video,
  active,
  playing,
  rate,
  warmHold,
  audible,
  captions,
  insets,
  onProgress,
  onSpeedWaiting,
  onFailed,
}: {
  video: VideoArtifact;
  active: boolean;
  playing: boolean;
  /** Video seconds per second: 1, or `REEL_HOLD_SPEED` while held. */
  rate: number;
  /**
   * A press may be about to become a hold: the narration is re-timed for
   * it now (in a worker), so the hold starts at once. Only a reel someone
   * presses pays for it.
   */
  warmHold: boolean;
  /** The feed's sound is on (unlocked by a tap): the narration sets the clock. */
  audible: boolean;
  /** The spoken words on the film. */
  captions: boolean;
  insets: () => ReelInsets;
  /** How far through the reel is (0 to 1), every frame while it plays. */
  onProgress: (fraction: number) => void;
  /** Whether the speed asked for is still waiting for the narration. */
  onSpeedWaiting: (waiting: boolean) => void;
  onFailed: () => void;
}) {
  if (active) preloadVideo(video);
  const frame = useRef<HTMLIFrameElement>(null);
  const mixer = useRef<ExplainerAudio | null>(null);
  // How much of this reel has been watched, for the same analytics as the
  // player, marked as seen in the feed.
  const watch = useRef<WatchTracker | null>(null);
  const visibleWatch = useRef<ReelWatchTracker | null>(null);
  const [drawn, setDrawn] = useState(false);
  // The speed the silent clock reads every frame.
  const speed = useRef(rate);
  const [ready, setReady] = useState(false);
  // Whether the frame on the stage has its first scene drawn (or is paused
  // on the built opening): until then the still shows instead.
  const [painted, setPainted] = useState(false);
  // Playing with sound, but the narration has not arrived this far yet.
  const [waiting, setWaiting] = useState(false);
  const duration = video.timing.DURATION;
  // Where the reel is, whichever clock moves it.
  const position = useRef(0);
  // Showing the built opening while paused at the start: play begins at 0.
  const resting = useRef(false);
  /** Where a play starts: on from where the reel is, or over from the top. */
  const playFrom = useEffectEvent(() => {
    const at = resting.current ? 0 : position.current;
    resting.current = false;
    return at >= duration - 0.05 ? 0 : at;
  });
  // A reel paused before it starts shows its opening scene built, at the
  // moment the stage names: late in the scene, with nothing moving.
  const [opening, setOpening] = useState(0);
  const paintedAt = (video.timing.beats[0]?.start ?? 0) + PAINTED_AFTER_S;

  const show = useCallback(
    (time: number, rest = false) => {
      position.current = time;
      frame.current?.contentWindow?.postMessage(
        { type: "seek", time, rest },
        window.location.origin,
      );
      // Once drawn it stays shown (a loop back to the start included)
      // until the reel leaves the screen.
      if (time >= paintedAt) setPainted(true);
    },
    [paintedAt],
  );

  const setProgress = useEffectEvent((time: number) => {
    onProgress(Math.min(1, time / duration));
    if (active && playing && painted && !document.hidden)
      visibleWatch.current?.frame(time, performance.now(), audible && ready);
    else visibleWatch.current?.pause();
  });

  // Read when the stage asks, so the handshake below runs once per video.
  const readInsets = useEffectEvent(insets);
  const readCaptions = useEffectEvent(() => captions);
  const reportFailure = useEffectEvent(onFailed);
  const reportSpeed = useEffectEvent(onSpeedWaiting);

  useEffect(() => {
    let cancelled = false;
    const fail = () => {
      if (!cancelled) reportFailure();
    };
    const onMessage = (event: MessageEvent<StageMessage>) => {
      if (
        event.origin !== window.location.origin ||
        event.source !== frame.current?.contentWindow
      )
        return;
      const message = event.data;
      if (message.type === "stage-ready") {
        frame.current?.contentWindow?.postMessage(
          {
            type: "load",
            spec: video.plan,
            meta: video.meta,
            timing: video.timing,
            captions: readCaptions(),
            layout: "reel",
            insets: readInsets(),
          },
          window.location.origin,
        );
      } else if (message.type === "ready") {
        show(0);
        setOpening(message.rest);
        setDrawn(true);
        watch.current = new WatchTracker(video.timing.DURATION, (name, extra) =>
          captureVideoEvent(name, video, { ...extra, surface: "reels" }),
        );
        visibleWatch.current = new ReelWatchTracker(
          video.timing.DURATION,
          (name, extra) =>
            captureVideoEvent(name, video, { ...extra, surface: "reels" }),
        );
        const audio = new ExplainerAudio(
          video,
          message.sfx,
          REEL_HOLD_SPEED,
          reelOutput(),
        );
        mixer.current = audio;
        // The download gave up, and the reel has played all that arrived.
        audio.onLost = fail;
        // Enough to play on from wherever the silent clock is by then.
        audio
          .load(message.sfx, () => position.current)
          .then(() => {
            if (!cancelled) setReady(true);
          })
          .catch(fail);
      } else if (message.type === "error") {
        console.error(`Reel stage: ${message.message}`);
        fail();
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
      mixer.current?.dispose();
      mixer.current = null;
    };
  }, [video, show]);

  useEffect(() => {
    speed.current = rate;
    const audio = mixer.current;
    if (!ready || !audio) return;
    reportSpeed(audible && audio.speed !== rate);
    audio
      .setRate(rate)
      .then(() => {
        if (mixer.current === audio && audio.speed === rate) reportSpeed(false);
      })
      .catch((error: unknown) => {
        console.error("Reel speed change failed", error);
      });
  }, [rate, ready, audible]);

  useEffect(() => {
    if (warmHold && ready) mixer.current?.prewarm(REEL_HOLD_SPEED);
  }, [warmHold, ready]);

  // Playing without sound (or while the narration still loads): the page's
  // own clock moves the picture, from where the reel is, at its speed,
  // starting over at its end.
  useEffect(() => {
    if (!drawn || !playing || (audible && ready)) return;
    let time = playFrom();
    let last = performance.now();
    let frameId = 0;
    const loop = (now: number) => {
      time += (Math.max(0, now - last) / 1000) * speed.current;
      last = now;
      if (time >= duration - 0.05) time = 0;
      show(time);
      setProgress(time);
      frameId = requestAnimationFrame(loop);
    };
    frameId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frameId);
      visibleWatch.current?.pause();
    };
  }, [drawn, playing, audible, ready, duration, show]);

  // Playing with sound: the picture follows the sound's clock every frame,
  // and the reel starts over at its end.
  useEffect(() => {
    const audio = mixer.current;
    const tracker = watch.current;
    if (!ready || !audio || !playing || !audible) return;
    let stopped = false;
    let restarting = false;
    let frameId = 0;
    const start = (from: number) => {
      restarting = true;
      audio
        .play(from)
        .catch((error: unknown) => {
          console.error("Reel audio could not start", error);
          return false;
        })
        .then((started) => {
          if (started && !stopped) tracker?.play(from);
        })
        .finally(() => {
          restarting = false;
        });
    };
    const loop = () => {
      if (stopped) return;
      if (!restarting && audio.isPlaying) {
        const time = audio.currentTime();
        setWaiting(audio.isWaiting);
        if (time >= duration - 0.05) {
          tracker?.pause();
          start(0);
          show(0);
          setProgress(0);
        } else {
          show(time);
          setProgress(time);
          tracker?.frame(time);
        }
      }
      frameId = requestAnimationFrame(loop);
    };
    // On from wherever the silent clock (or the last play) left it.
    const from = playFrom();
    audio.seek(from);
    start(from);
    frameId = requestAnimationFrame(loop);
    return () => {
      stopped = true;
      cancelAnimationFrame(frameId);
      setWaiting(false);
      audio.pause();
      visibleWatch.current?.pause();
      tracker?.pause();
    };
  }, [ready, playing, audible, duration, show]);

  // Captions come on with the sound (a stage still building takes them in
  // its load message).
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { type: "captions", on: captions },
      window.location.origin,
    );
  }, [captions]);

  // Off screen, a reel waits at its start for the next time it comes round
  // (its still shows meanwhile). On screen but paused at its very start, it
  // shows its opening scene built.
  useEffect(() => {
    if (!drawn || playing) return;
    if (!active) {
      mixer.current?.seek(0);
      resting.current = false;
      show(0);
      setPainted(false);
      setProgress(0);
    } else if (position.current === 0) {
      show(opening, true);
      resting.current = true;
    }
  }, [active, drawn, playing, opening, show]);

  return (
    <>
      <iframe
        ref={frame}
        className={styles.stage}
        data-shown={drawn && painted ? "true" : undefined}
        src={STAGE_PATH}
        title={`${video.meta.owner}/${video.meta.repo} explained`}
        // Same-origin by design; the stage's own CSP (script files only, no
        // inline script, no network) is the boundary for model-written text.
        referrerPolicy="no-referrer"
        tabIndex={-1}
        aria-hidden="true"
      />
      {waiting && rate === 1 && (
        <span className={styles.holdSign} data-waiting="" aria-hidden="true">
          <ActivityMark />
          Loading…
        </span>
      )}
    </>
  );
}
