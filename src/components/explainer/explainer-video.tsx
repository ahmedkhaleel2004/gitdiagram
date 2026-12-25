"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import Link from "next/link";
import { CircleAlert, Clapperboard, RotateCcw } from "lucide-react";
import {
  formatPrice,
  startVideoCheckout,
  type ExplainerVideoState,
  type VideoPausedReason,
} from "~/features/explainer/api";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import { lookUpStoredVideo } from "~/features/explainer/stored-video";
import {
  clearVideoRun,
  releaseVideoRun,
  startVideoRun,
  useVideoRun,
  type VideoRun,
} from "~/features/explainer/runs";
import type {
  VideoArtifact,
  VideoGenerationStage,
} from "~/features/explainer/types";
import { useAdminTools } from "~/features/admin/tools";
import { modelLabel, modelLabels } from "~/features/explainer/model-label";
import { ActivityMark } from "~/components/generation/activity-mark";
import { useGenerationClock } from "~/components/generation/generation-status";
import {
  ExplainerPlayer,
  type ExplainerPlayerHandle,
} from "./explainer-player";
import { GenerationRows, ScriptPreview } from "./explainer-progress";
import { PlayerSkeleton } from "./player-skeleton";
import { ExplainerShare } from "./explainer-share";
import styles from "./explainer-video.module.css";

const STAGE_TITLES: Record<VideoGenerationStage, string> = {
  reading: "Reading the code",
  planning: "Writing the script",
  designing: "Designing the scenes and recording the voice",
  saving: "Saving the video",
};

function isTouchMac() {
  return navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
}

const PAUSED: Record<VideoPausedReason, string> = {
  audience:
    "Making new videos is in early access in a few places for now. Every video already made is free to watch.",
  device:
    "Making new videos needs a computer here for now. Every video already made is free to watch.",
  limit:
    "Today's free videos have all been made. Check back tomorrow; every video already made is free to watch.",
  paused:
    "New videos are paused for now. Try again later; every video already made is free to watch.",
  voice:
    "New videos are paused for a few minutes. Try again soon; every video already made is free to watch.",
  unavailable:
    "New videos are unavailable right now. Try again soon; every video already made is free to watch.",
};

/** The same, when this visitor can buy the video instead. */
const PAYABLE: Record<VideoPausedReason, string> = {
  audience: "Free videos are in early access in a few places for now.",
  device: "Free videos need a computer here for now.",
  limit: "Today's free videos are used up.",
  paused: "Free videos are paused for now.",
  voice: "Free videos are paused for a few minutes.",
  unavailable: "Free videos are unavailable right now.",
};

// The checkout session Stripe sends a payer back with (see payments.ts).
const PAID_SESSION = /^cs_(?:live|test)_[A-Za-z0-9]{10,200}$/;

function paidSessionInAddress(): string | undefined {
  const value = new URLSearchParams(window.location.search).get("paid");
  return value && PAID_SESSION.test(value) ? value : undefined;
}

// A stored video belongs to everyone: only the operator, in operator mode
// (opened from the dashboard), can replace one (or anyone in local development).
const DEVELOPMENT = process.env.NODE_ENV === "development";

/** Whether this browser should offer "Regenerate video". */
function useCanRegenerate(): boolean {
  const adminTools = useAdminTools();
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    if (DEVELOPMENT || !adminTools) return;
    const controller = new AbortController();
    // The switch is only this browser's preference; the session decides.
    fetch("/api/admin/session", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => response.json() as Promise<{ admin?: boolean }>)
      .then((body) => setAdmin(body.admin === true))
      .catch(() => undefined);
    return () => controller.abort();
  }, [adminTools]);
  return DEVELOPMENT || (adminTools && admin);
}

// While someone else's run is being made, look for the finished video this often.
const WAITING_POLL_MS = 5_000;

type PanelState =
  | { kind: "loading" }
  /** The stored video could not be looked up; retrying only looks again. */
  | { kind: "lookupError"; message: string }
  | {
      kind: "empty";
      canGenerate: boolean;
      paused: VideoPausedReason | null;
      /** What buying the video costs in US cents, when this visitor can. */
      priceCents: number | null;
    }
  | VideoRun;

/** What the panel shows for a lookup of the stored video. */
function lookedUp({
  video,
  canGenerate,
  paused,
  anyDevice,
  generating,
  payable,
  priceCents,
}: ExplainerVideoState): PanelState {
  if (video) return { kind: "ready", video };
  if (generating) return { kind: "waiting" };
  const price = payable ? priceCents : null;
  // iPads report a desktop Mac to the server; hold them back when this
  // visitor was let in only as a desktop. They can still buy the video.
  if (isTouchMac() && !anyDevice)
    return {
      kind: "empty",
      canGenerate: false,
      paused: "device",
      priceCents: price,
    };
  return { kind: "empty", canGenerate, paused, priceCents: price };
}

function Elapsed({ startedAt }: { startedAt: number }) {
  const { seconds } = useGenerationClock({
    running: true,
    paused: false,
    startedAt,
  });
  return (
    <span className={styles.elapsed} aria-label={`${seconds} seconds elapsed`}>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

/** Who is making the film, and roughly how long it takes. */
function MakingLine({ model, repo }: { model?: string; repo: string }) {
  const [director, designer] = model ? modelLabels(model) : [];
  if (director && designer)
    return (
      <>
        {director} writes the script for {repo}, and {designer} designs every
        scene while the narration is recorded. Usually a little over a minute.
      </>
    );
  return (
    <>
      {director ?? "GitDiagram"} reads {repo}, writes a script and designs every
      scene while the narration is recorded.{" "}
      {model?.startsWith("gpt-")
        ? "Usually a minute or two."
        : "Usually under a minute."}
    </>
  );
}

/** What a page may add under a ready video: its scenes, more videos. */
export interface ExplainerVideoExtras {
  video: VideoArtifact;
  /** Play the film from a moment (seconds). */
  playFrom: (time: number) => void;
  /** Hear where the film is (seconds) whenever it moves; returns the undo. */
  onTime: (listener: (time: number) => void) => () => void;
}

export function ExplainerVideo({
  username,
  repo,
  initialVideo = null,
  afterPlayer,
  extras: Extras,
}: {
  username: string;
  repo: string;
  /** Stored public video already read during SSR (skips the initial /api/video round trip). */
  initialVideo?: VideoArtifact | null;
  /** Shown right under the player's bar (the watch page's ways onward). */
  afterPlayer?: ReactNode;
  /** Shown at the foot of a ready video (the watch page's scenes and more). */
  extras?: ComponentType<ExplainerVideoExtras>;
}) {
  // A payer back from Stripe: their run starts instead of a lookup.
  const [paid] = useState(paidSessionInAddress);
  const [lookedUpState, setState] = useState<PanelState>(() =>
    initialVideo && !paid
      ? { kind: "ready", video: initialVideo }
      : { kind: "loading" },
  );
  const [lookup, setLookup] = useState(0);
  // A run this tab started outlives the panel (see runs.ts) and wins over
  // whatever the lookup found.
  const run = useVideoRun(username, repo);
  const state: PanelState = run ?? lookedUpState;
  const canRegenerate = useCanRegenerate();
  const [confirming, setConfirming] = useState(false);
  const [checkout, setCheckout] = useState<{
    opening: boolean;
    error?: string;
  }>({ opening: false });
  // The time on screen, so feedback can say which moment it is about.
  const position = useRef(0);
  const player = useRef<ExplainerPlayerHandle>(null);
  // What the page beside the film follows (a scene list).
  const timeListeners = useRef(new Set<(time: number) => void>());
  const onTime = useCallback((time: number) => {
    position.current = time;
    for (const listener of timeListeners.current) listener(time);
  }, []);
  const playFrom = useCallback(
    (time: number) => player.current?.playFrom(time),
    [],
  );
  const listenToTime = useCallback((listener: (time: number) => void) => {
    const listeners = timeListeners.current;
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);

  useEffect(() => {
    if (paid) {
      startVideoRun(username, repo, undefined, paid);
      return () => releaseVideoRun(username, repo);
    }
    if (initialVideo && lookup === 0) {
      return () => releaseVideoRun(username, repo);
    }
    const controller = new AbortController();
    lookUpStoredVideo(username, repo, controller.signal)
      .then((result) => setState(lookedUp(result)))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          kind: "lookupError",
          message:
            error instanceof Error
              ? error.message
              : "Could not load the video.",
        });
      });
    return () => {
      controller.abort();
      releaseVideoRun(username, repo);
    };
  }, [username, repo, lookup, paid, initialVideo]);

  // Once the paid video is here, the address is the plain watch page again,
  // fit to share.
  const ready = state.kind === "ready";
  useEffect(() => {
    if (!paid || !ready) return;
    const address = new URL(window.location.href);
    address.searchParams.delete("paid");
    window.history.replaceState(window.history.state, "", address);
  }, [paid, ready]);

  // How many people are offered the video for a price, and why.
  const offered =
    state.kind === "empty" && !state.canGenerate ? state.priceCents : null;
  const offeredFor = state.kind === "empty" ? state.paused : null;
  useEffect(() => {
    if (offered === null) return;
    captureAnalyticsEvent("video_paywall_viewed", {
      video_repo: `${username}/${repo}`,
      reason: offeredFor,
      price_cents: offered,
    });
  }, [offered, offeredFor, username, repo]);

  // A run is under way somewhere (another tab, or before a reload): look for
  // its video until it lands.
  const waiting = state.kind === "waiting";
  const paidRetries = useRef(0);
  useEffect(() => {
    if (!waiting) return;
    const controller = new AbortController();
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy) return;
      busy = true;
      lookUpStoredVideo(username, repo, controller.signal)
        .then((result) => {
          if (result.generating) return;
          clearVideoRun(username, repo);
          // The run a payer was waiting for is gone and left no video (its
          // server died): ask again, and the payment makes it this time.
          if (paid && !result.video && paidRetries.current < 2) {
            paidRetries.current++;
            startVideoRun(username, repo, undefined, paid);
            return;
          }
          setState(lookedUp(result));
        })
        // A missed poll is retried on the next tick.
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    }, WAITING_POLL_MS);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [waiting, username, repo, paid]);

  const generate = () => {
    // A failed regeneration keeps the stored video, so it stays one click away.
    const previous =
      state.kind === "ready"
        ? state.video
        : state.kind === "error"
          ? state.previous
          : undefined;
    setConfirming(false);
    startVideoRun(username, repo, previous, paid);
  };

  // Back from Stripe with the browser's Back button, the page can return as it
  // was left, still opening the checkout.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setCheckout({ opening: false });
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const buy = (priceCents: number) => {
    captureAnalyticsEvent("video_checkout_clicked", {
      video_repo: `${username}/${repo}`,
      reason: offeredFor,
      price_cents: priceCents,
    });
    setCheckout({ opening: true });
    startVideoCheckout(username, repo)
      .then((url) => window.location.assign(url))
      .catch((error: unknown) =>
        setCheckout({
          opening: false,
          error:
            error instanceof Error
              ? error.message
              : "Could not open the checkout.",
        }),
      );
  };

  const retryLookup = () => {
    setState({ kind: "loading" });
    setLookup((value) => value + 1);
  };

  if (state.kind === "loading") return <PlayerSkeleton />;

  if (state.kind === "ready") {
    const { video } = state;
    return (
      <div className={`${styles.panel} ${styles.enter}`}>
        <ExplainerPlayer
          key={video.createdAt}
          artifact={video}
          onTime={onTime}
          handle={player}
        />
        {afterPlayer}
        <div className={styles.meta}>
          <span>
            {new Set(video.plan.beats.map((beat) => beat.scene)).size} scenes ·{" "}
            {Math.round(video.timing.DURATION)}s
          </span>
          <span>
            Made with {modelLabel(video.stats.model)} in{" "}
            {(video.stats.totalMs / 1000).toFixed(0)}s
          </span>
          {canRegenerate &&
            (confirming ? (
              <span className={styles.metaConfirm}>
                Replace this video for everyone?
                <button
                  type="button"
                  className={styles.metaButton}
                  onClick={generate}
                >
                  Regenerate
                </button>
                <button
                  type="button"
                  className={styles.metaButton}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                className={styles.metaButton}
                onClick={() => setConfirming(true)}
              >
                Regenerate video
              </button>
            ))}
        </div>
        <ExplainerShare video={video} position={() => position.current} />
        {Extras && (
          <Extras video={video} onTime={listenToTime} playFrom={playFrom} />
        )}
      </div>
    );
  }

  if (state.kind === "generating")
    return (
      <div className={`e6-pocket ${styles.feedback} ${styles.enter}`}>
        <div className={styles.statusLine}>
          <ActivityMark />
          <h2
            className={`${styles.statusTitle} ${styles.shimmer}`}
            aria-live="polite"
            aria-atomic="true"
          >
            {STAGE_TITLES[state.stage]}
          </h2>
          <Elapsed startedAt={state.startedAt} />
        </div>
        <p className={styles.description}>
          <MakingLine model={state.progress.model} repo={repo} />
        </p>
        <div className={styles.progressBody}>
          <GenerationRows stage={state.stage} progress={state.progress} />
          {state.progress.narration && (
            <ScriptPreview lines={state.progress.narration} />
          )}
        </div>
      </div>
    );

  if (state.kind === "waiting")
    return (
      <div className={`e6-pocket ${styles.feedback} ${styles.enter}`}>
        <div className={styles.statusLine}>
          <ActivityMark />
          <h2 className={`${styles.statusTitle} ${styles.shimmer}`}>
            This video is being made right now
          </h2>
        </div>
        <p className={styles.description}>
          It will appear here as soon as it is ready, usually in a minute or
          two.
        </p>
      </div>
    );

  if (state.kind === "lookupError")
    return (
      <div className={`e6-pocket ${styles.feedback} ${styles.enter}`}>
        <div className={styles.statusLine}>
          <CircleAlert size={17} aria-hidden="true" />
          <div role="alert">
            <h2 className={styles.statusTitle}>{state.message}</h2>
          </div>
        </div>
        <div className={styles.cta}>
          <button
            type="button"
            className={`e6-key ${styles.key}`}
            onClick={retryLookup}
          >
            <RotateCcw size={15} aria-hidden="true" />
            Try again
          </button>
        </div>
      </div>
    );

  const failed = state.kind === "error";
  const paused = !failed && !state.canGenerate;
  const price = paused && state.kind === "empty" ? state.priceCents : null;
  return (
    <div
      className={`e6-pocket ${styles.feedback} ${styles.notice} ${styles.enter}`}
    >
      <div className={styles.noticeText}>
        <div className={styles.statusLine}>
          {failed ? (
            <CircleAlert size={17} aria-hidden="true" />
          ) : (
            <Clapperboard size={17} aria-hidden="true" />
          )}
          {failed ? (
            // The alert wraps the heading so it keeps its heading role.
            <div role="alert">
              <h2 className={styles.statusTitle}>{state.message}</h2>
            </div>
          ) : (
            <h2 className={styles.statusTitle}>
              There&apos;s no video of {repo} yet
            </h2>
          )}
        </div>
        {!failed && (
          <p className={styles.description}>
            {paused
              ? price !== null
                ? `${PAYABLE[state.paused ?? "limit"]} You can still have this one made for ${formatPrice(price)}, and it will be free for everyone to watch.`
                : PAUSED[state.paused ?? "limit"]
              : "A narrated 90-second tour: what the project does, how its parts fit together, and a few of the decisions inside."}
          </p>
        )}
      </div>
      <div className={styles.cta}>
        {paused && price !== null && (
          <button
            type="button"
            className={`e6-key ${styles.key}`}
            onClick={() => buy(price)}
            disabled={checkout.opening}
          >
            <Clapperboard size={15} aria-hidden="true" />
            {checkout.opening
              ? "Opening checkout…"
              : `Make it for ${formatPrice(price)}`}
          </button>
        )}
        {paused ? (
          <Link
            href="/videos"
            className={`${price === null ? "e6-key" : "e6-key-quiet"} ${styles.key}`}
          >
            {price === null && <Clapperboard size={15} aria-hidden="true" />}
            Watch the videos
          </Link>
        ) : (
          state.canGenerate && (
            <button
              type="button"
              className={`e6-key ${styles.key}`}
              onClick={generate}
            >
              <Clapperboard size={15} aria-hidden="true" />
              {failed ? "Try again" : "Make the video"}
            </button>
          )
        )}
        {failed && state.previous && (
          <button
            type="button"
            className={`e6-key-quiet ${styles.key}`}
            onClick={() => {
              clearVideoRun(username, repo);
              setState({ kind: "ready", video: state.previous! });
            }}
          >
            Keep the current video
          </button>
        )}
      </div>
      {checkout.error && (
        <p role="alert" className={styles.description}>
          {checkout.error}
        </p>
      )}
    </div>
  );
}
