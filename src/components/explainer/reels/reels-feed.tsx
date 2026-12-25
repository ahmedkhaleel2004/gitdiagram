"use client";

import { IntentLink } from "~/components/intent-link";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  FastForward,
  Link2,
  MessageSquareHeart,
  Network,
  Play,
  Send,
  Star,
  Volume2,
  VolumeX,
} from "lucide-react";
import { loadVideoPage } from "~/features/explainer/load-video-page";
import type { VideoCard, VideoPage } from "~/features/explainer/catalog-types";
import {
  cardOf,
  isAliasOf,
  loadReelVideo,
  newCards,
  parseReelParam,
  reelKey,
  reelOutput,
  reelPath,
  shuffled,
} from "~/features/explainer/reels";
import type { VideoArtifact } from "~/features/explainer/types";
import { videoFileUrl } from "~/features/explainer/file-url";
import { useCanSendFeedback } from "~/features/explainer/feedback";
import { captureVideoEvent } from "~/features/explainer/watch-analytics";
import { formatCompact } from "~/lib/format";
import { BrandMark } from "~/components/e6/brand-mark";
import { ActivityMark } from "~/components/generation/activity-mark";
import { RepoName } from "~/components/e6/repo-name";
import { GitHubIcon } from "~/components/icons/github-icon";
import { useVideoVolume, VolumeSlider } from "../video-volume";
import { VideoFeedbackForm } from "../video-feedback";
import { REEL_HOLD_SPEED, ReelStage, type ReelInsets } from "./reel-stage";
import styles from "./reels.module.css";

// Stages built either side of the one on screen, so a swipe lands on a
// drawn, voiced reel; videos fetched this far ahead.
const BUILT_AROUND = 1;
const FETCHED_AHEAD = 2;
// More cards are asked for when this few are left.
const LOAD_MORE_AT = 4;
const SETTLE_MS = 120;
// Reels this close to the one on screen show their still while the stage
// builds (or waits, off screen), so a swipe never lands on a blank one.
const STILL_AROUND = 2;
/** Room kept between the captions and the reel's own title and buttons. */
const CAPTION_SAFE_PX = 20;
// A press on either side of a playing reel held this long plays it at
// `REEL_HOLD_SPEED` until let go; moving further than this first is a swipe.
const HOLD_DELAY_MS = 300;
const HOLD_SLOP_PX = 10;

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/**
 * The reels feed: every stored video, one tall screen each, played in the
 * engine's reel layout. The reel on screen plays at once without sound
 * (with its captions); the first tap, or the sound key, turns the sound on,
 * and from then on a tap pauses and plays. The rest wait at their start.
 * With reduced motion nothing plays until it is tapped.
 */
export function ReelsFeed({
  initial,
  initialVideos,
}: {
  initial: VideoPage;
  initialVideos?: Record<string, VideoArtifact | null>;
}) {
  const [cards, setCards] = useState(initial.cards);
  const [videos, setVideos] = useState<Record<string, VideoArtifact | null>>(
    {},
  );
  const [failed, setFailed] = useState<Record<string, true>>({});
  const [active, setActive] = useState(0);
  // The sound has been turned on by a tap (the browser allows it no sooner).
  const [soundOn, setSoundOn] = useState(false);
  const [paused, setPaused] = useState(false);
  // Each tap that pauses or plays a started reel, for a brief sign of it.
  const [tapped, setTapped] = useState<{
    count: number;
    paused: boolean;
  } | null>(null);
  const { volume, muted, setMuted, changeVolume } = useVideoVolume();
  // A press and hold on a side of the reel on screen: 2x while it lasts.
  const [holding, setHolding] = useState(false);
  // A press on a side began: the narration gets ready for a hold.
  const [warmHold, setWarmHold] = useState(false);
  const hold = useRef<{
    timer: number;
    x: number;
    y: number;
    /** The hold took: the click its release makes must not pause. */
    took: boolean;
  }>({ timer: 0, x: 0, y: 0, took: false });
  const holdingRef = useRef(false);
  // Feedback on a reel (priority places only): which one, and at what moment.
  const canFeedback = useCanSendFeedback();
  const [feedback, setFeedback] = useState<{
    card: VideoCard;
    at?: number;
  } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const topBar = useRef<HTMLDivElement>(null);
  const activeRef = useRef(0);
  // A video opened by link, which the feed moves to once it is in the list.
  const landOn = useRef<string | null>(null);
  const pages = useRef({
    next: initial.page + 1,
    total: initial.totalPages,
    loading: false,
  });

  // Reduced motion: no reel plays until it is tapped.
  useEffect(() => {
    if (prefersReducedMotion()) setPaused(true);
  }, []);

  // The page behind the feed must not scroll.
  useEffect(() => {
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = overflow;
    };
  }, []);

  // The browser's bars take the feed's own colour: the dark top in the dark
  // theme, the film's paper in the light one.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (!meta) return;
    const before = meta.content;
    const root = document.documentElement;
    const apply = () => {
      meta.content = root.classList.contains("dark") ? "#0b0810" : "#f3e9fe";
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => {
      observer.disconnect();
      meta.content = before;
    };
  }, []);

  // A link to one video opens the feed on it.
  useEffect(() => {
    const wanted = parseReelParam(
      new URLSearchParams(window.location.search).get("v"),
    );
    if (!wanted) return;
    loadReelVideo(wanted)
      .then((video) => {
        // Only while the feed still stands at its start.
        if (!video || activeRef.current !== 0) return;
        const card = cardOf(video);
        landOn.current = reelKey(card);
        setVideos((known) => ({ ...known, [reelKey(card)]: video }));
        setCards((feed) => [
          card,
          ...feed.filter((other) => !isAliasOf(other, card)),
        ]);
      })
      .catch(() => {
        // The feed opens on its own first video instead.
      });
  }, []);

  // Scroll snapping holds on to the reel it had snapped to when one is put
  // in above it, so the feed is moved onto the linked one itself.
  useEffect(() => {
    const element = scroller.current;
    const index = cards.findIndex((card) => reelKey(card) === landOn.current);
    if (!element || index < 0) return;
    landOn.current = null;
    element.scrollTo({ top: index * element.clientHeight });
  }, [cards]);

  // The reel on screen is the one the scroll settled on.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let timer = 0;
    const settle = () => {
      window.clearTimeout(timer);
      const index = Math.round(
        element.scrollTop / Math.max(1, element.clientHeight),
      );
      if (index === activeRef.current) return;
      activeRef.current = index;
      window.clearTimeout(hold.current.timer);
      holdingRef.current = false;
      setHolding(false);
      setWarmHold(false);
      setActive(index);
      setPaused(prefersReducedMotion());
      setTapped(null);
    };
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(settle, SETTLE_MS);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("scrollend", settle);
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("scrollend", settle);
    };
  }, []);

  // Fetch the videos around the one on screen, and more cards near the end.
  useEffect(() => {
    for (
      let index = Math.max(0, active - BUILT_AROUND);
      index <= active + FETCHED_AHEAD && index < cards.length;
      index++
    ) {
      const card = cards[index]!;
      const key = reelKey(card);
      if (key in videos) continue;
      // Read with the page (the first reel): taken here, after hydration, so
      // its stage starts as one fetched here does (one in the server's HTML
      // never started playing), only without the round trip.
      const seeded = initialVideos?.[key];
      if (seeded !== undefined) {
        setVideos((known) => ({ ...known, [key]: seeded }));
        continue;
      }
      loadReelVideo(card)
        .then((video) => {
          setVideos((known) => ({ ...known, [key]: video }));
          // An earlier try may have failed.
          setFailed(({ [key]: _, ...others }) => others);
        })
        .catch(() => setFailed((known) => ({ ...known, [key]: true })));
    }
    const more = pages.current;
    if (
      active < cards.length - LOAD_MORE_AT ||
      more.loading ||
      more.next > more.total
    )
      return;
    more.loading = true;
    const params = new URLSearchParams({
      sort: "stars_desc",
      page: String(more.next),
    });
    loadVideoPage(params.toString())
      .then((page) => {
        more.next = page.page + 1;
        more.total = page.totalPages;
        setCards((feed) => [...feed, ...newCards(feed, shuffled(page.cards))]);
      })
      .catch(() => {
        // Asked again the next time the feed moves.
      })
      .finally(() => {
        more.loading = false;
      });
  }, [active, cards, videos, initialVideos]);

  // The address names the reel on screen, so it can be shared as it is.
  const current = cards[active];
  useEffect(() => {
    if (current) window.history.replaceState(null, "", reelPath(current));
  }, [current]);

  // A call or another app took the sound: show the reel paused.
  useEffect(() => {
    if (!soundOn) return;
    const { context } = reelOutput();
    const onChange = () => {
      if (context.state !== "running") setPaused(true);
    };
    context.addEventListener("statechange", onChange);
    return () => context.removeEventListener("statechange", onChange);
  }, [soundOn]);

  useEffect(() => {
    if (!soundOn) return;
    const { context, destination } = reelOutput();
    destination.gain.setTargetAtTime(volume / 100, context.currentTime, 0.005);
  }, [volume, soundOn]);

  // Another tab or app in front: the silent reel stops too.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) setPaused(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  /** Sound may only start inside a tap: resume the shared output there. */
  const unlock = () => {
    const session = (
      navigator as Navigator & { audioSession?: { type: string } }
    ).audioSession;
    if (session) session.type = "playback";
    reelOutput()
      .context.resume()
      .catch(() => {
        // The next tap tries again.
      });
  };

  /** Sound on, from this tap (the reel plays on with it). */
  const turnSoundOn = () => {
    unlock();
    setSoundOn(true);
    setMuted(false);
    setPaused(false);
  };

  const startHold = (event: React.PointerEvent) => {
    hold.current.took = false;
    const side =
      event.target instanceof HTMLElement ? event.target.dataset.side : null;
    if (paused || !side || !event.isPrimary || event.button !== 0) return;
    setWarmHold(true);
    window.clearTimeout(hold.current.timer);
    hold.current.x = event.clientX;
    hold.current.y = event.clientY;
    hold.current.timer = window.setTimeout(() => {
      hold.current.took = true;
      holdingRef.current = true;
      setHolding(true);
    }, HOLD_DELAY_MS);
  };

  // A press that moves before it takes is a swipe (a touch scroll cancels
  // it anyway; a mouse drag does not).
  const moveHold = (event: React.PointerEvent) => {
    if (holdingRef.current) return;
    const { x, y } = hold.current;
    if (Math.hypot(event.clientX - x, event.clientY - y) > HOLD_SLOP_PX)
      window.clearTimeout(hold.current.timer);
  };

  const endHold = () => {
    window.clearTimeout(hold.current.timer);
    holdingRef.current = false;
    setHolding(false);
  };

  // While held, the finger may drift: the feed stays on this reel. The
  // first move after a hold takes is still cancelable, as no scroll began.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onTouchMove = (event: TouchEvent) => {
      if (holdingRef.current && event.cancelable) event.preventDefault();
    };
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => element.removeEventListener("touchmove", onTouchMove);
  }, []);

  const onTap = (event: React.MouseEvent) => {
    // The release of a hold is not a tap. Enter or Space (a click with no
    // detail) always is.
    const afterHold = hold.current.took;
    hold.current.took = false;
    if (afterHold && event.detail !== 0) return;
    // The first tap on a silent reel brings its sound, as the chip says.
    if (!soundOn && !paused) {
      turnSoundOn();
      return;
    }
    unlock();
    if (!soundOn) setSoundOn(true);
    const next = !paused;
    setPaused(next);
    setTapped((last) => ({ count: (last?.count ?? 0) + 1, paused: next }));
  };

  const goTo = useCallback((index: number) => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTo({
      top: Math.max(0, index) * element.clientHeight,
      behavior: "smooth",
    });
  }, []);

  const toggleSound = useEffectEvent(() => {
    if (!soundOn) turnSoundOn();
    else setMuted((value) => !value);
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;
      if (event.key === "ArrowDown" || event.key === "j") {
        event.preventDefault();
        goTo(activeRef.current + 1);
      } else if (event.key === "ArrowUp" || event.key === "k") {
        event.preventDefault();
        goTo(activeRef.current - 1);
      } else if (event.key === "m") toggleSound();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo]);

  const topInset = () => topBar.current?.offsetHeight ?? 56;

  if (!cards.length)
    return (
      <div className={styles.shell}>
        <AllVideosLink />
        <div className={styles.column}>
          <div className={styles.empty}>
            <p>No videos yet.</p>
            <IntentLink href="/videos">Back to videos</IntentLink>
          </div>
        </div>
      </div>
    );

  return (
    <div className={styles.shell} data-silent={!soundOn || undefined}>
      <AllVideosLink />
      <div className={styles.column}>
        <div ref={scroller} className={styles.scroller}>
          {cards.map((card, index) => {
            const key = reelKey(card);
            return (
              <ReelSlide
                key={key}
                card={card}
                video={videos[key]}
                failed={Boolean(failed[key]) || videos[key] === null}
                built={Math.abs(index - active) <= BUILT_AROUND}
                still={Math.abs(index - active) <= STILL_AROUND}
                tapped={index === active ? tapped : null}
                active={index === active}
                playing={index === active && !paused}
                holding={index === active && holding && !paused}
                warmHold={index === active && warmHold}
                showPaused={index === active && paused}
                silent={!soundOn}
                topInset={topInset}
                onTap={onTap}
                onHoldStart={startHold}
                onHoldMove={moveHold}
                onHoldEnd={endHold}
                onSoundOn={turnSoundOn}
                onFeedback={
                  canFeedback
                    ? (at) => {
                        setPaused(true);
                        setFeedback({ card, at });
                      }
                    : undefined
                }
                onFailed={() =>
                  setFailed((known) => ({ ...known, [key]: true }))
                }
              />
            );
          })}
        </div>
        <div ref={topBar} className={styles.topBar}>
          <IntentLink
            href="/videos"
            className={styles.back}
            aria-label="Back to videos"
          >
            <ChevronLeft size={24} strokeWidth={2.5} aria-hidden="true" />
          </IntentLink>
          <h1 className={styles.wordmark}>
            <BrandMark className={styles.brand} />
            <span className="sr-only">GitDiagram </span>
            Reels
          </h1>
          <VolumeSlider
            volume={soundOn ? volume : 0}
            onChange={(value) => {
              if (!soundOn && value > 0) turnSoundOn();
              changeVolume(value);
            }}
          />
          {/* The sound key: silent until it (or a tap on the reel) turns
              the sound on, then mute and unmute. */}
          <button
            type="button"
            className={`e6-key-quiet ${styles.iconButton}`}
            onClick={() => {
              if (!soundOn) turnSoundOn();
              else {
                unlock();
                setMuted((value) => !value);
              }
            }}
            aria-pressed={!soundOn || muted}
            aria-label={!soundOn || muted ? "Unmute" : "Mute"}
          >
            {muted || !soundOn ? <VolumeX size={20} /> : <Volume2 size={20} />}
          </button>
        </div>
        {feedback && (
          <div className={styles.feedbackSheet}>
            <button
              type="button"
              className={styles.feedbackBackdrop}
              onClick={() => setFeedback(null)}
              aria-label="Close feedback"
            />
            <div className={styles.feedbackPanel}>
              <VideoFeedbackForm
                username={feedback.card.owner}
                repo={feedback.card.repo}
                position={() => feedback.at}
                onClose={() => setFeedback(null)}
              />
            </div>
          </div>
        )}
      </div>
      <div className={styles.nav}>
        <button
          type="button"
          className={`e6-key-quiet ${styles.iconButton}`}
          onClick={() => goTo(activeRef.current - 1)}
          disabled={active === 0}
          aria-label="Previous video"
        >
          <ChevronUp size={22} />
        </button>
        <button
          type="button"
          className={`e6-key-quiet ${styles.iconButton}`}
          onClick={() => goTo(activeRef.current + 1)}
          disabled={active >= cards.length - 1}
          aria-label="Next video"
        >
          <ChevronDown size={22} />
        </button>
      </div>
    </div>
  );
}

/** Wide screens: the way back to the gallery, beside the phone-shaped feed. */
function AllVideosLink() {
  return (
    <IntentLink href="/videos" className={`e6-key-quiet ${styles.allVideos}`}>
      <ArrowLeft size={16} aria-hidden="true" />
      Videos
    </IntentLink>
  );
}

function ReelSlide({
  card,
  video,
  failed,
  built,
  still,
  tapped,
  active,
  playing,
  holding,
  warmHold,
  showPaused,
  silent,
  topInset,
  onTap,
  onHoldStart,
  onHoldMove,
  onHoldEnd,
  onSoundOn,
  onFeedback,
  onFailed,
}: {
  card: VideoCard;
  video: VideoArtifact | null | undefined;
  failed: boolean;
  built: boolean;
  /** Near the reel on screen: its still shows under the stage. */
  still: boolean;
  /** The last tap that paused or played it (a brief sign answers it). */
  tapped: { count: number; paused: boolean } | null;
  active: boolean;
  playing: boolean;
  /** Pressed and held on a side: playing at `REEL_HOLD_SPEED`. */
  holding: boolean;
  warmHold: boolean;
  showPaused: boolean;
  /** The sound is not on yet: the reel plays silently, and one tap brings it. */
  silent: boolean;
  topInset: () => number;
  onTap: (event: React.MouseEvent) => void;
  onHoldStart: (event: React.PointerEvent) => void;
  onHoldMove: (event: React.PointerEvent) => void;
  onHoldEnd: () => void;
  onSoundOn: () => void;
  /** Open feedback on this reel, at the moment on screen. */
  onFeedback?: (at?: number) => void;
  onFailed: () => void;
}) {
  const slide = useRef<HTMLElement>(null);
  const info = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const fraction = useRef(0);
  const [copied, setCopied] = useState(false);
  // Held for 2×, but the narration it needs is still loading.
  const [speedWaiting, setSpeedWaiting] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  const name = `${card.owner}/${card.repo}`;
  const diagram = `/${card.owner.toLowerCase()}/${card.repo.toLowerCase()}`;

  // What the page covers of the frame, so the scene and captions keep clear.
  const insets = (): ReelInsets => {
    const box = slide.current?.getBoundingClientRect();
    const text = info.current?.getBoundingClientRect();
    const buttons = rail.current?.getBoundingClientRect();
    return {
      top: topInset(),
      bottom: (box && text ? box.bottom - text.top : 140) + CAPTION_SAFE_PX,
      right: (box && buttons ? box.right - buttons.left : 64) + 8,
    };
  };

  const share = async () => {
    const url = new URL(reelPath(card), window.location.origin).toString();
    // Some browsers have no share sheet (desktop Firefox, http pages).
    const native = typeof navigator.share === "function";
    const count = () => {
      if (video)
        captureVideoEvent("video_shared", video, {
          method: native ? "native" : "link",
          surface: "reels",
        });
    };
    if (native) {
      // Closing the sheet without sharing is not a share.
      await navigator
        .share({ title: `${name} explained`, url })
        .then(count)
        .catch(() => undefined);
      return;
    }
    count();
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt("Copy this link", url);
    }
  };

  return (
    <section
      ref={slide}
      className={styles.slide}
      aria-label={`${name}: ${card.title}`}
      aria-current={active ? "true" : undefined}
    >
      <div className={styles.placeholder} aria-hidden="true">
        <p>{card.title}</p>
      </div>
      {still && !failed && <ReelStill card={card} />}
      {built && video && !failed && (
        <ReelStage
          video={video}
          active={active}
          playing={playing}
          rate={holding ? REEL_HOLD_SPEED : 1}
          warmHold={warmHold}
          audible={!silent}
          insets={insets}
          onProgress={(played) => {
            fraction.current = played;
            if (progress.current)
              progress.current.style.transform = `scaleX(${played})`;
          }}
          onSpeedWaiting={setSpeedWaiting}
          onFailed={onFailed}
        />
      )}
      {/* Inside the scrolling feed, so a swipe that starts on it moves to
          the next reel; only a tap (no movement) clicks it. */}
      <button
        type="button"
        className={styles.tap}
        onClick={onTap}
        onPointerDown={onHoldStart}
        onPointerMove={onHoldMove}
        onPointerUp={onHoldEnd}
        onPointerCancel={onHoldEnd}
        onPointerLeave={onHoldEnd}
        // A long press means 2x, not the browser's own menu.
        onContextMenu={(event) => event.preventDefault()}
        aria-label={
          silent && playing
            ? `Turn on the sound for ${name}`
            : playing
              ? `Pause ${name}`
              : `Play ${name}`
        }
      >
        <span className={styles.holdZone} data-side="start" />
        <span className={styles.holdZone} data-side="end" />
        {showPaused && (
          <span className={styles.pausedIcon} aria-hidden="true">
            <Play size={26} fill="currentColor" />
          </span>
        )}
        {/* Playing again: a brief sign that the tap was heard. */}
        {tapped && !tapped.paused && playing && (
          <span
            key={tapped.count}
            className={styles.tapSign}
            aria-hidden="true"
          >
            <Play size={24} fill="currentColor" />
          </span>
        )}
        {failed && (
          <span className={styles.unavailable}>
            This video could not be loaded. Swipe on.
          </span>
        )}
      </button>
      {/* Silent until asked: one small key under the top bar, clear of
          the film's own picture, that turns the sound on. */}
      {holding && (
        <span className={styles.holdSign} aria-hidden="true">
          {speedWaiting ? (
            <ActivityMark />
          ) : (
            <FastForward size={12} fill="currentColor" strokeWidth={0} />
          )}
          {REEL_HOLD_SPEED}×
        </span>
      )}
      {silent && active && !failed && !holding && (
        <button
          type="button"
          className={styles.soundChip}
          onClick={onSoundOn}
          aria-label="Turn on the sound"
        >
          <VolumeX size={14} aria-hidden="true" />
          {/* "Tap" on a touch screen, "Click" with a mouse. */}
          <span aria-hidden="true">
            <span className={styles.tapWord}>Tap</span>
            <span className={styles.clickWord}>Click</span> for sound
          </span>
        </button>
      )}
      <div ref={info} className={styles.info}>
        <p className={styles.repo}>
          <span className={styles.avatar} aria-hidden="true">
            {card.owner.charAt(0).toUpperCase()}
          </span>
          <RepoName
            owner={card.owner}
            repo={card.repo}
            className={styles.repoName}
            ownerClassName={styles.repoOwner}
          />
        </p>
        <p className={styles.title}>{card.title}</p>
        <p className={styles.meta}>
          {card.language && <span>{card.language}</span>}
          <IntentLink href={`${diagram}/video`} className={styles.metaLink}>
            Full video
          </IntentLink>
        </p>
      </div>
      <div ref={rail} className={styles.rail}>
        <a
          href={`https://github.com/${name}`}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.railItem}
          aria-label={`${name} on GitHub, ${card.stars.toLocaleString("en")} stars`}
        >
          <span className={styles.railIcon}>
            <GitHubIcon className={styles.githubMark} aria-hidden="true" />
          </span>
          <span className={styles.railLabel}>
            <Star
              size={9}
              fill="currentColor"
              strokeWidth={0}
              aria-hidden="true"
            />
            {formatCompact(card.stars)}
          </span>
        </a>
        <IntentLink
          href={diagram}
          className={styles.railItem}
          aria-label={`Diagram of ${name}`}
        >
          <span className={styles.railIcon}>
            <Network size={21} />
          </span>
          <span className={styles.railLabel}>Diagram</span>
        </IntentLink>
        <button
          type="button"
          className={styles.railItem}
          onClick={() => void share()}
          aria-label={`Share ${name}`}
        >
          <span className={styles.railIcon}>
            {copied ? <Link2 size={21} /> : <Send size={20} />}
          </span>
          <span className={styles.railLabel} aria-live="polite">
            {copied ? "Copied" : "Share"}
          </span>
        </button>
        {onFeedback && (
          <button
            type="button"
            className={styles.railItem}
            onClick={() =>
              onFeedback(
                video ? fraction.current * video.timing.DURATION : undefined,
              )
            }
            aria-label={`Send feedback on the video of ${name}`}
          >
            <span className={`${styles.railIcon} ${styles.feedbackIcon}`}>
              <MessageSquareHeart size={21} />
            </span>
            <span className={styles.railLabel}>Feedback</span>
          </button>
        )}
      </div>
      <div className={styles.progressTrack} aria-hidden="true">
        <div ref={progress} className={styles.progress} />
      </div>
    </section>
  );
}

/**
 * The film's own still, under the stage: what a reel shows while its stage
 * builds or waits off screen (a phone may not draw a stage it cannot see).
 * Left out when it cannot be loaded; the title card under it stays.
 */
function ReelStill({ card }: { card: VideoCard }) {
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");
  if (state === "failed") return null;
  return (
    <div className={styles.still} data-state={state} aria-hidden="true">
      <div className={styles.stillFrame}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a stored render, already sized */}
        <img
          src={videoFileUrl(card, "still")}
          alt=""
          decoding="async"
          ref={(image) => {
            if (
              image?.complete &&
              image.naturalWidth > 0 &&
              state === "loading"
            )
              setState("shown");
          }}
          onLoad={() => setState("shown")}
          onError={() => setState("failed")}
        />
      </div>
    </div>
  );
}
