import {
  looksLikeCollection,
  RELEVANCE_COLLECTION_PENALTY,
  roundDraw,
} from "~/features/browse/catalog";
import { fetchExplainerVideo } from "./api";
import type { VideoCard } from "./catalog-types";
import type { VideoArtifact } from "./types";
import { isAliasOf, isFeaturable, reelKey } from "./video-names";

export { cardOf, isAliasOf, isFeaturable, reelKey } from "./video-names";

// Reels: every stored video in a vertical feed, one screen each.

/** The feed opened on one video: what the share button hands out. */
export function reelPath(card: { owner: string; repo: string }): string {
  return `/reels?v=${encodeURIComponent(`${card.owner}/${card.repo}`)}`;
}

/** The video a reels link opens on (`?v=owner/repo`), if it names one. */
export function parseReelParam(
  value: string | null,
): { owner: string; repo: string } | null {
  // GitHub's own rules: owners are letters, digits, hyphens and underscores;
  // repositories add dots and underscores, but are never "." or "..".
  const match =
    /^([A-Za-z0-9](?:[A-Za-z0-9_-]{0,38}))\/((?!\.{1,2}$)[\w.-]{1,100})$/.exec(
      value ?? "",
    );
  return match ? { owner: match[1]!, repo: match[2]! } : null;
}

/** A fresh order for a page of cards, so the feed is not a ranked list. */
export function shuffled<T>(items: T[], random = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Cards not already in the feed (nor another name for one), in their own order. */
export function newCards(feed: VideoCard[], more: VideoCard[]): VideoCard[] {
  const kept = feed.slice();
  return more.filter((card) => {
    if (kept.some((other) => isAliasOf(card, other))) return false;
    kept.push(card);
    return true;
  });
}

/** How long one draw of the feed's opening lasts. */
export const REELS_DRAW_MS = 15 * 60 * 1000;
/** How far each turn's draw reaches, in tenfolds of stars. */
const REELS_DRAW_SPREAD = 0.3;
/** What a video made this week adds (in tenfolds of stars), fading by the week. */
const REELS_FRESH_BONUS = 0.6;
const REELS_FRESH_DAYS = 7;

/** The draw of the feed's opening at a moment. */
export function reelsRound(now = Date.now()): number {
  return Math.floor(now / REELS_DRAW_MS);
}

/**
 * The feed's opening: its cards (the most-starred videos and the newest
 * well-known ones) drawn again every `REELS_DRAW_MS`, so the first reel and
 * the order after it change from visit to visit. Stars count most (a tenfold
 * is worth a tenfold); a video made this week counts extra; lists and
 * collections (`looksLikeCollection`) count less; tools never featured go to
 * the end. Another name for a repository already in the feed is left out.
 */
export function openingOrder(
  cards: VideoCard[],
  round: number,
  now = Date.now(),
): VideoCard[] {
  const unique = newCards([], cards);
  const drawn = unique
    .filter(isFeaturable)
    .map((card) => {
      const ageDays =
        Math.max(0, now - Date.parse(card.createdAt)) / 86_400_000;
      const fresh = Number.isFinite(ageDays)
        ? REELS_FRESH_BONUS * Math.exp(-ageDays / REELS_FRESH_DAYS)
        : 0;
      const score =
        Math.log10(Math.max(0, card.stars) + 1) +
        fresh -
        (looksLikeCollection({ repo: card.repo, language: card.language })
          ? RELEVANCE_COLLECTION_PENALTY
          : 0) +
        REELS_DRAW_SPREAD * roundDraw(reelKey(card), round);
      return { card, score };
    })
    .sort((left, right) => right.score - left.score)
    .map(({ card }) => card);
  return [...drawn, ...unique.filter((card) => !isFeaturable(card))];
}

// Videos asked for once per page view: the reel on screen and the next few
// share one request each. A failed read is forgotten, so a retry asks again.
const videos = new Map<string, Promise<VideoArtifact | null>>();

export function loadReelVideo(card: {
  owner: string;
  repo: string;
}): Promise<VideoArtifact | null> {
  const key = reelKey(card);
  let pending = videos.get(key);
  if (!pending) {
    pending = fetchExplainerVideo(card.owner, card.repo).then(
      (state) => state.video,
    );
    pending.catch(() => videos.delete(key));
    videos.set(key, pending);
  }
  return pending;
}

/** The feed's sound output: one context, unlocked by the first tap, and one volume control. */
export interface ReelOutput {
  context: AudioContext;
  /** Where every reel's mix goes; its gain sets the feed volume. */
  destination: GainNode;
}

let output: ReelOutput | null = null;

/** The page's one reel output, made the first time it is asked for. */
export function reelOutput(): ReelOutput {
  if (!output) {
    const context = new AudioContext();
    const destination = context.createGain();
    destination.gain.value = 0;
    destination.connect(context.destination);
    output = { context, destination };
  }
  return output;
}
