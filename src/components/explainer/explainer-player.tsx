"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  CircleAlert,
  Captions,
  CaptionsOff,
  FastForward,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { ExplainerAudio, type SfxCue } from "~/features/explainer/audio-mixer";
import { ActivityMark } from "~/components/generation/activity-mark";
import { STAGE_PATH } from "~/features/explainer/engine";
import type { VideoArtifact } from "~/features/explainer/types";
import {
  captureVideoEvent,
  WatchTracker,
} from "~/features/explainer/watch-analytics";
import styles from "./explainer-video.module.css";
import { preloadVideo } from "./preload-video";
import { useVideoVolume, VolumeSlider } from "./video-volume";
import { pickKeySpot, stageObstacles, type KeySpot } from "./play-key-spot";

type StageMessage =
  | { type: "stage-ready" }
  | { type: "ready"; duration: number; sfx: SfxCue[]; rest: number }
  | { type: "error"; message: string };

const STAGE_TIMEOUT_MS = 20_000;
const CAPTIONS_KEY = "gitdiagram.video.captions";
// Each press of the speed button moves to the next.
const SPEEDS = [1, 1.25, 1.5, 2, 0.75];
// Pressing and holding either side of the picture plays at this speed.
const HOLD_SPEED = 2;
const HOLD_DELAY_MS = 300;
// Arrow keys on the seek bar move this far.
const SEEK_STEP_SECONDS = 5;
// Full screen on a short screen (a phone on its side) the keys float over
// the film and step aside this long after the last touch while it plays.
// Keep in step with explainer-video.module.css (@container player).
const COMPACT_HEIGHT = 520;
const IDLE_MS = 2600;

const formatTime = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * Makes everything on the page but `element` inert (no focus, no clicks,
 * hidden from assistive technology); returns the undo.
 */
function inertAround(element: HTMLElement): () => void {
  const changed: Element[] = [];
  for (
    let node: Element = element;
    node.parentElement && node !== document.body;
    node = node.parentElement
  )
    for (const sibling of node.parentElement.children)
      if (sibling !== node && !sibling.hasAttribute("inert")) {
        sibling.setAttribute("inert", "");
        changed.push(sibling);
      }
  return () => {
    for (const sibling of changed) sibling.removeAttribute("inert");
  };
}

// Preferences are best effort: storage can be blocked (private modes, strict
// cookie settings), and the player works the same without it.
function readCaptionsPreference(): boolean {
  try {
    return window.localStorage.getItem(CAPTIONS_KEY) !== "0";
  } catch {
    return true;
  }
}

function saveCaptionsPreference(on: boolean) {
  try {
    window.localStorage.setItem(CAPTIONS_KEY, on ? "1" : "0");
  } catch {
    // Not remembered; this visit still uses the choice.
  }
}

/**
 * Plays an explainer live: the scene engine runs in a same-origin frame (not
 * sandboxed; its own strict CSP is the boundary for model-written text), the
 * audio mixes in this page, and every frame seeks the scene timeline to the
 * audio clock so picture and sound cannot drift.
 */
/** What the page around the player may ask of it (a scene list). */
export interface ExplainerPlayerHandle {
  /** Play from `time` (seconds), once the video is ready. */
  playFrom: (time: number) => void;
}

export function ExplainerPlayer({
  artifact,
  onTime,
  handle,
}: {
  artifact: VideoArtifact;
  /** Told the time on screen whenever it moves (feedback reads it). */
  onTime?: (time: number) => void;
  handle?: Ref<ExplainerPlayerHandle>;
}) {
  preloadVideo(artifact);
  const shell = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const audio = useRef<ExplainerAudio | null>(null);
  const scrubber = useRef<HTMLInputElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const shownTime = useRef("0:00");
  const [ready, setReady] = useState(false);
  const queuedTime = useRef<number | null>(null);
  const [queued, setQueued] = useState(false);
  const queue = useCallback((time: number | null) => {
    queuedTime.current = time;
    setQueued(time !== null);
    if (time !== null)
      void audio.current?.unlock().catch(() => {
        // play() tries again when the narration is ready.
      });
  }, []);
  const [playing, setPlaying] = useState(false);
  // Playing, but the narration has not arrived this far yet.
  const [waiting, setWaiting] = useState(false);
  const [ended, setEnded] = useState(false);
  // Where the play key stands on the paused frame (see play-key-spot.ts);
  // null until it has been placed, and the key waits unseen till then.
  const [keySpot, setKeySpot] = useState<KeySpot | null>(null);
  const playKey = useRef<HTMLSpanElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  // Bumped when a paused frame changes (a scrub), to place the key again.
  const [framed, setFramed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Captions start on; only a visitor's own "off" choice is remembered.
  const [captions, setCaptions] = useState(readCaptionsPreference);
  // iPhone Safari cannot put an element in fullscreen; fill the window instead.
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // On its side with Safari's bars still showing: a hint that a swipe
  // folds them away.
  const [barsShowing, setBarsShowing] = useState(false);
  const [speed, setSpeed] = useState(1);
  const { volume, muted, setMuted, changeVolume } = useVideoVolume();
  const readVolume = useEffectEvent(() => volume);
  const [holding, setHolding] = useState(false);
  // The speed it really plays at: a new one takes the whole narration.
  const [heardSpeed, setHeardSpeed] = useState(1);
  // The floating keys are hidden; the next touch only brings them back.
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef(0);
  const wokeByTouch = useRef(false);
  // A touch on a side of the film may turn into a hold: the keys come back
  // on its click (a tap), never during the press, so a 2x hold keeps them
  // off the captions.
  const wakeOnClick = useRef(false);
  const pressingSide = useRef(false);
  const holdTimer = useRef(0);
  // A hold ends with a click; that click must not pause the video.
  const held = useRef(false);
  const captionsRef = useRef(captions);
  const duration = artifact.timing.DURATION;
  const createdAt = artifact.createdAt;
  const totalTime = formatTime(duration);
  // How much of this video has been watched, for analytics; a new video
  // starts over.
  const tracker = useRef<{ createdAt: string; watch: WatchTracker } | null>(
    null,
  );
  const watch = useCallback(() => {
    if (tracker.current?.createdAt !== createdAt)
      tracker.current = {
        createdAt,
        watch: new WatchTracker(duration, (event, extra) =>
          captureVideoEvent(event, artifact, extra),
        ),
      };
    return tracker.current.watch;
  }, [artifact, createdAt, duration]);

  const seekStage = useCallback(
    (time: number) => {
      frame.current?.contentWindow?.postMessage(
        { type: "seek", time },
        window.location.origin,
      );
      if (scrubber.current) {
        scrubber.current.value = String(time);
        // The groove's purple fill runs up to now.
        scrubber.current.style.setProperty(
          "--played",
          `${duration > 0 ? Math.min(100, (time / duration) * 100) : 0}%`,
        );
      }
      onTime?.(time);
      // Runs every frame; the clock text only changes once a second.
      const shown = formatTime(time);
      if (clock.current && shown !== shownTime.current) {
        shownTime.current = shown;
        clock.current.textContent = shown;
        scrubber.current?.setAttribute(
          "aria-valuetext",
          `${shown} of ${totalTime}`,
        );
      }
    },
    [duration, onTime, totalTime],
  );

  useEffect(() => {
    scrubber.current?.setAttribute(
      "aria-valuetext",
      `${shownTime.current} of ${totalTime}`,
    );
  }, [totalTime]);

  // Full window: the page behind takes no focus, and Escape leaves. Held
  // upright (the film turned sideways) the page must not scroll. On its side
  // it may: a swipe over the film then scrolls the hidden page, which is
  // what makes iPhone Safari fold its bars away, so the film fills the
  // whole screen; the page goes back to where it was on the way out.
  useEffect(() => {
    if (!expanded) return;
    const element = shell.current;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    const scrolledTo = window.scrollY;
    const upright = window.matchMedia?.("(orientation: portrait)");
    const lock = () => {
      root.style.overflow = !upright || upright.matches ? "hidden" : overflow;
    };
    lock();
    upright?.addEventListener?.("change", lock);
    // A touch screen on its side, shorter than the screen itself: the
    // browser's bars are taking part of it.
    const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const measureBars = () =>
      setBarsShowing(
        touch &&
          !upright?.matches &&
          window.innerHeight <
            Math.min(window.screen.width, window.screen.height) - 40,
      );
    measureBars();
    const hintTimer = window.setTimeout(() => setBarsShowing(false), 5000);
    window.addEventListener("resize", measureBars);
    // The part of the window the browser's bars leave visible: on a phone
    // on its side with Safari's bars showing, the full window runs under
    // them and would cut off the foot of the film and its keys.
    const visible = window.visualViewport;
    const VISIBLE_KEYS = ["--vv-top", "--vv-left", "--vv-width", "--vv-height"];
    const fitVisible = () => {
      if (!element || !visible) return;
      const { offsetTop, offsetLeft, width, height } = visible;
      [offsetTop, offsetLeft, width, height].forEach((value, index) =>
        element.style.setProperty(VISIBLE_KEYS[index]!, `${value}px`),
      );
    };
    fitVisible();
    visible?.addEventListener("resize", fitVisible);
    visible?.addEventListener("scroll", fitVisible);
    const restoreInert = element ? inertAround(element) : () => undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(hintTimer);
      window.removeEventListener("resize", measureBars);
      visible?.removeEventListener("resize", fitVisible);
      visible?.removeEventListener("scroll", fitVisible);
      for (const key of VISIBLE_KEYS) element?.style.removeProperty(key);
      setBarsShowing(false);
      upright?.removeEventListener?.("change", lock);
      root.style.overflow = overflow;
      if (window.scrollY !== scrolledTo) window.scrollTo(0, scrolledTo);
      restoreInert();
      window.removeEventListener("keydown", onKey);
      // Safari tints its status bar and toolbar from the full-window player
      // and keeps that black after it shrinks back, until the element leaves
      // the page. Take it out of layout for two frames, holding its space.
      const parent = element?.parentElement;
      if (!element || !parent) return;
      const minHeight = parent.style.minHeight;
      parent.style.minHeight = `${parent.offsetHeight}px`;
      element.style.display = "none";
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          element.style.display = "";
          parent.style.minHeight = minHeight;
        }),
      );
    };
  }, [expanded]);

  useEffect(() => {
    const onChange = () =>
      setFullscreen(document.fullscreenElement === shell.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const covered = expanded || fullscreen;
  const scheduleIdle = () => {
    window.clearTimeout(idleTimer.current);
    const element = shell.current;
    if (!playing || !covered || !element) return;
    idleTimer.current = window.setTimeout(() => {
      // Keys in use (a keyboard on them) stay.
      if (
        element.clientHeight <= COMPACT_HEIGHT &&
        !element.querySelector(":focus-visible")
      )
        setIdle(true);
    }, IDLE_MS);
  };
  const scheduleIdleOnChange = useEffectEvent(scheduleIdle);
  useEffect(() => {
    setIdle(false);
    scheduleIdleOnChange();
    return () => window.clearTimeout(idleTimer.current);
  }, [playing, covered]);
  const wake = (event?: React.PointerEvent) => {
    if (event?.type === "pointermove" && pressingSide.current) return;
    if (event?.type === "pointerdown") {
      pressingSide.current =
        playing &&
        event.target instanceof HTMLElement &&
        Boolean(event.target.dataset.side);
      if (idle && event.pointerType !== "mouse") {
        if (pressingSide.current) {
          wakeOnClick.current = true;
          return;
        }
        wokeByTouch.current = true;
      }
    }
    if (idle) setIdle(false);
    scheduleIdle();
  };

  const currentArtifact = useEffectEvent(() => artifact);

  // Hand the plan to the stage, then load the audio the stage says it needs.
  // Keyed like the frame (the video's createdAt and the attempt), so this
  // only starts over when the frame does and sends stage-ready again.
  useEffect(() => {
    const artifact = currentArtifact();
    const mixer = new ExplainerAudio(artifact, [], HOLD_SPEED);
    audio.current = mixer;
    let cancelled = false;
    const cancelQueued = () => {
      if (queuedTime.current === null) return;
      mixer.pause();
      queue(null);
    };
    const fail = (message: string) => {
      if (cancelled) return;
      cancelQueued();
      setError(message);
    };
    const cancelIfHidden = () => {
      if (document.hidden) cancelQueued();
    };
    document.addEventListener("visibilitychange", cancelIfHidden);
    // Never spin forever: a stage that neither loads nor reports an error
    // fails. The narration download gets its own allowance once the stage is
    // ready, and a load that finishes late still clears the message.
    let timeout = 0;
    const wait = (message: string) => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => {
        fail(message);
      }, STAGE_TIMEOUT_MS);
    };
    wait("The video took too long to load.");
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
            spec: artifact.plan,
            meta: artifact.meta,
            timing: artifact.timing,
            captions: captionsRef.current,
          },
          window.location.origin,
        );
      } else if (message.type === "ready") {
        // A captions toggle pressed while the stage was building.
        frame.current?.contentWindow?.postMessage(
          { type: "captions", on: captionsRef.current },
          window.location.origin,
        );
        // Until the viewer presses play, the frame rests where the poster
        // and the gallery still do: late in the opening scene, nothing
        // moving, no caption.
        frame.current?.contentWindow?.postMessage(
          { type: "seek", time: message.rest, rest: true },
          window.location.origin,
        );
        mixer.setVolume(readVolume() / 100);
        // A call or an app switch stopped the sound: show the video paused.
        mixer.onInterrupted = () => {
          if (cancelled) return;
          tracker.current?.watch.pause();
          setPlaying(false);
        };
        // The download gave up, and the film has played all that arrived.
        mixer.onLost = () => {
          if (cancelled) return;
          mixer.pause();
          tracker.current?.watch.pause();
          setPlaying(false);
          fail("The narration could not be loaded.");
        };
        wait("The narration took too long to load.");
        mixer
          .load(message.sfx)
          .then(() => {
            window.clearTimeout(timeout);
            if (cancelled) return;
            setError(null);
            setHeardSpeed(1);
            setReady(true);
          })
          .catch(() => {
            window.clearTimeout(timeout);
            fail("The narration could not be loaded.");
          });
      } else if (message.type === "error") {
        window.clearTimeout(timeout);
        console.error(`Explainer stage: ${message.message}`);
        fail("The video could not be drawn.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", cancelIfHidden);
      queuedTime.current = null;
      mixer.dispose();
      audio.current = null;
    };
  }, [createdAt, attempt, queue]);

  useEffect(() => {
    audio.current?.setVolume(volume / 100);
  }, [volume]);

  const rate = holding && playing ? HOLD_SPEED : speed;
  useEffect(() => {
    const mixer = audio.current;
    if (!ready || !mixer) return;
    mixer
      .setRate(rate)
      .then(() => {
        if (audio.current === mixer) setHeardSpeed(mixer.speed);
      })
      .catch((error: unknown) => {
        console.error("Explainer speed change failed", error);
      });
  }, [rate, ready]);
  const speedWaiting = ready && rate !== heardSpeed;

  // While playing, every frame seeks the stage to the audio clock.
  useEffect(() => {
    if (!playing) return;
    let frameId = 0;
    const loop = () => {
      const mixer = audio.current;
      if (!mixer?.isPlaying) return;
      const time = mixer.currentTime();
      setWaiting(mixer.isWaiting);
      watch().frame(Math.min(time, duration));
      if (time >= duration) {
        watch().pause();
        mixer.pause();
        seekStage(duration);
        setPlaying(false);
        setEnded(true);
        return;
      }
      seekStage(time);
      frameId = requestAnimationFrame(loop);
    };
    frameId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frameId);
      setWaiting(false);
    };
  }, [playing, duration, seekStage, watch]);

  // Paused, the key finds a place on the frame where nothing is: on the
  // resting frame, wherever a pause or a scrub leaves the film, at the end
  // card, and again when the frame changes size. The stage applies a seek
  // a moment after it is sent, so the frame is read once it has.
  useEffect(() => {
    if (!ready || playing) return;
    const stage = frame.current;
    const key = playKey.current;
    if (!stage || !key) return;
    let timer = 0;
    const place = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const box = stage.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const obstacles = stageObstacles(stage);
        // Full screen on a short screen, the keys float over the frame's foot.
        const bar = controls.current?.getBoundingClientRect();
        if (bar && bar.top < box.bottom && bar.bottom > box.top)
          obstacles.push({
            left: bar.left - box.left,
            top: bar.top - box.top,
            width: bar.width,
            height: bar.height,
          });
        // The whole key's size, words included, even while it is compact.
        const compact = key.hasAttribute("data-compact");
        key.removeAttribute("data-compact");
        const size = { width: key.offsetWidth, height: key.offsetHeight };
        if (compact) key.setAttribute("data-compact", "");
        setKeySpot(
          pickKeySpot(
            { width: box.width, height: box.height },
            size,
            obstacles,
          ),
        );
      }, 90);
    };
    place();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(stage);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [ready, playing, ended, framed]);

  const play = useCallback(
    async (from?: number) => {
      const mixer = audio.current;
      if (!mixer || !ready) return;
      let started = false;
      try {
        started = await mixer.play(from ?? (ended ? 0 : mixer.currentTime()));
      } catch (error) {
        // The browser would not start the sound; the video stays paused.
        console.error("Explainer audio could not start", error);
      }
      // A pause, seek or newer play took over while this one waited.
      if (!started || audio.current !== mixer) return;
      setEnded(false);
      setPlaying(true);
      watch().play(mixer.currentTime());
    },
    [ended, ready, watch],
  );

  const pause = useCallback(() => {
    audio.current?.pause();
    watch().pause();
    setPlaying(false);
  }, [watch]);

  const playFrom = useCallback(
    (time: number) => {
      if (error) return;
      const to = Math.min(duration, Math.max(0, time));
      if (!ready) {
        queue(to);
        return;
      }
      setEnded(false);
      watch().pause();
      audio.current?.seek(to);
      seekStage(to);
      void play(to);
    },
    [duration, error, play, queue, ready, seekStage, watch],
  );

  useEffect(() => {
    const time = queuedTime.current;
    if (!ready || time === null) return;
    queue(null);
    if (document.hidden) audio.current?.pause();
    else playFrom(time);
  }, [playFrom, queue, ready]);

  const toggle = () => {
    if (queued) {
      audio.current?.pause();
      queue(null);
    } else if (!ready) queue(0);
    else if (playing) pause();
    else void play();
  };

  const cycleSpeed = () =>
    setSpeed((value) => SPEEDS[(SPEEDS.indexOf(value) + 1) % SPEEDS.length]!);

  const startHold = (event: React.PointerEvent) => {
    held.current = false;
    const side =
      event.target instanceof HTMLElement ? event.target.dataset.side : null;
    if (!playing || !side || !event.isPrimary || event.button !== 0) return;
    // Stretch the narration for a hold now, so a hold starts at once. Only
    // viewers who might hold pay for it (a phone's CPU and memory).
    audio.current?.prewarm(HOLD_SPEED);
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => {
      held.current = true;
      setHolding(true);
      // Full screen, the keys step aside for the hold: the captions under
      // them are what a viewer speeding through reads.
      if (covered) {
        window.clearTimeout(idleTimer.current);
        wakeOnClick.current = false;
        setIdle(true);
      }
    }, HOLD_DELAY_MS);
  };

  const endHold = () => {
    pressingSide.current = false;
    window.clearTimeout(holdTimer.current);
    setHolding(false);
  };

  const onSurfaceClick = (event: React.MouseEvent) => {
    // A touch on the hidden keys' film brings them back, nothing more.
    if (wokeByTouch.current) {
      wokeByTouch.current = false;
      return;
    }
    if (wakeOnClick.current) {
      wakeOnClick.current = false;
      setIdle(false);
      scheduleIdle();
      return;
    }
    const afterHold = held.current;
    held.current = false;
    // Only the pointer's own click ends a hold; Enter or Space (a click with
    // no detail) always toggles, even after a hold released off the player.
    if (afterHold && event.detail !== 0) return;
    toggle();
  };

  const toggleCaptions = () => {
    const next = !captions;
    captionsRef.current = next;
    setCaptions(next);
    saveCaptionsPreference(next);
    frame.current?.contentWindow?.postMessage(
      { type: "captions", on: next },
      window.location.origin,
    );
  };

  const toggleFullscreen = () => {
    const element = shell.current;
    if (!element) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (expanded) setExpanded(false);
    else if (document.fullscreenEnabled && element.requestFullscreen)
      element.requestFullscreen().catch(() => setExpanded(true));
    else setExpanded(true);
  };

  // A fresh frame (new key) replays the whole stage handshake.
  const retry = () => {
    setError(null);
    setReady(false);
    setPlaying(false);
    setEnded(false);
    setKeySpot(null);
    setAttempt((value) => value + 1);
  };

  const scrub = (time: number) => {
    const mixer = audio.current;
    if (!mixer) return;
    setEnded(false);
    setFramed((value) => value + 1);
    // A jump is not watching; playing resumes the count from the new time.
    watch().pause();
    if (mixer.isPlaying) void play(time);
    else {
      mixer.seek(time);
      seekStage(time);
    }
  };

  useImperativeHandle(handle, () => ({ playFrom }), [playFrom]);

  // Arrow keys move a few seconds, not a range input's tiny step.
  const onScrubberKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const now = Number(event.currentTarget.value);
    const to =
      event.key === "ArrowLeft" || event.key === "ArrowDown"
        ? now - SEEK_STEP_SECONDS
        : event.key === "ArrowRight" || event.key === "ArrowUp"
          ? now + SEEK_STEP_SECONDS
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? duration
              : null;
    if (to === null) return;
    event.preventDefault();
    scrub(Math.min(duration, Math.max(0, to)));
  };

  return (
    <div
      ref={shell}
      className={styles.shell}
      data-expanded={expanded ? "true" : undefined}
      data-idle={(covered && idle) || undefined}
      onPointerDownCapture={covered ? wake : undefined}
      onPointerMove={covered ? wake : undefined}
      onKeyDownCapture={covered ? () => wake() : undefined}
      onFocusCapture={covered ? () => wake() : undefined}
    >
      <div className={styles.player}>
        <iframe
          key={`${createdAt}:${attempt}`}
          ref={frame}
          className={styles.stage}
          src={STAGE_PATH}
          title={`${artifact.meta.owner}/${artifact.meta.repo} explainer video`}
          // Same-origin by design; the stage's own CSP (script files only,
          // no inline script, no network) is the boundary for model-written text.
          referrerPolicy="no-referrer"
          tabIndex={-1}
          aria-hidden="true"
        />
        {error ? (
          <div className={styles.surface} role="alert">
            <span className={styles.skeletonLabel}>
              <CircleAlert size={17} aria-hidden="true" />
              {error}
              <button
                type="button"
                className={styles.metaButton}
                onClick={retry}
              >
                Try again
              </button>
            </span>
          </div>
        ) : (
          <button
            type="button"
            className={styles.surface}
            onClick={onSurfaceClick}
            onPointerDown={startHold}
            onPointerUp={endHold}
            onPointerCancel={endHold}
            onPointerLeave={endHold}
            onContextMenu={(event) => event.preventDefault()}
            aria-label={
              queued
                ? "Cancel playback"
                : playing
                  ? "Pause explainer"
                  : "Play explainer"
            }
          >
            <span className={styles.holdZone} data-side="start" />
            <span className={styles.holdZone} data-side="end" />
            {!playing &&
              (ready ? (
                <span
                  key="play"
                  className={styles.bigPlay}
                  ref={playKey}
                  data-ended={ended || undefined}
                  data-placed={keySpot ? "" : undefined}
                  data-compact={keySpot?.compact ? "" : undefined}
                  style={
                    keySpot
                      ? {
                          left: `${(keySpot.x * 100).toFixed(3)}%`,
                          top: `${(keySpot.y * 100).toFixed(3)}%`,
                        }
                      : undefined
                  }
                >
                  {ended ? (
                    <RotateCcw aria-hidden="true" />
                  ) : (
                    <Play fill="currentColor" aria-hidden="true" />
                  )}
                  <span aria-hidden="true">{ended ? "Replay" : "Play"}</span>
                  {!ended && (
                    <span className={styles.bigPlayTime} aria-hidden="true">
                      {totalTime}
                    </span>
                  )}
                </span>
              ) : (
                <span key="starting" className={styles.skeletonLabel}>
                  <ActivityMark />
                  <span className={styles.shimmer}>
                    {queued ? "Starting… Tap to cancel" : "Tap to play"}
                  </span>
                </span>
              ))}
            {waiting && (
              <span className={styles.skeletonLabel} data-waiting="">
                <ActivityMark />
                <span className={styles.shimmer}>Loading…</span>
              </span>
            )}
          </button>
        )}
        {expanded && barsShowing && (
          <span className={styles.barsHint} aria-hidden="true">
            Swipe up to fill the screen
          </span>
        )}
        {holding && playing && (
          <span className={styles.holdBadge} aria-hidden="true">
            {speedWaiting ? (
              <ActivityMark />
            ) : (
              <FastForward size={13} fill="currentColor" />
            )}
            {HOLD_SPEED}×
          </span>
        )}
      </div>
      <div ref={controls} className={styles.controls}>
        <button
          type="button"
          className={`e6-key-quiet ${styles.controlButton} ${styles.playButton}`}
          onClick={toggle}
          disabled={Boolean(error)}
          aria-label={queued ? "Cancel" : playing ? "Pause" : "Play"}
        >
          {playing || queued ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <input
          ref={scrubber}
          className={`${styles.slider} ${styles.scrubber}`}
          type="range"
          min={0}
          max={duration}
          step={0.05}
          defaultValue={0}
          disabled={!ready}
          aria-label="Seek"
          onChange={(event) => scrub(Number(event.target.value))}
          onKeyDown={onScrubberKey}
        />
        <span className={styles.time}>
          <span ref={clock}>0:00</span>
          <span className={styles.total}>{` / ${totalTime}`}</span>
        </span>
        <button
          type="button"
          className={`e6-key-quiet ${styles.controlButton}`}
          onClick={() => setMuted((value) => !value)}
          aria-pressed={muted}
          aria-label={muted ? "Unmute" : "Mute"}
          title={muted ? "Unmute" : "Mute"}
        >
          {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <VolumeSlider volume={volume} onChange={changeVolume} />
        <button
          type="button"
          className={`e6-key-quiet ${styles.controlButton} ${styles.speedButton}`}
          onClick={cycleSpeed}
          data-waiting={(speedWaiting && !holding) || undefined}
          aria-label={`Playback speed ${speed}×${speedWaiting && !holding ? " once it has loaded" : ""}, change`}
          title="Playback speed"
        >
          {speed}×
        </button>
        <button
          type="button"
          className={`e6-key-quiet ${styles.controlButton}`}
          onClick={toggleCaptions}
          aria-pressed={captions}
          aria-label={captions ? "Hide captions" : "Show captions"}
        >
          {captions ? <Captions size={18} /> : <CaptionsOff size={18} />}
        </button>
        <button
          type="button"
          className={`e6-key-quiet ${styles.controlButton}`}
          onClick={toggleFullscreen}
          aria-label={
            expanded || fullscreen ? "Exit full screen" : "Full screen"
          }
        >
          {expanded || fullscreen ? (
            <Minimize size={17} />
          ) : (
            <Maximize size={17} />
          )}
        </button>
      </div>
    </div>
  );
}
