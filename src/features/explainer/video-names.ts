import type { VideoCard } from "./catalog-types";
import type { VideoArtifact } from "./types";

// Who is who among the stored videos: one repository under two names, and
// the tools never featured. Small, so the gallery can use it without the
// reels' player code.

export const reelKey = (card: { owner: string; repo: string }) =>
  `${card.owner.toLowerCase()}/${card.repo.toLowerCase()}`;

/**
 * Two cards for one repository under its old and new names (GitHub keeps
 * both working after a rename, so both get stored): the same name and the
 * same film, or the same name and all but the same star count.
 */
export function isAliasOf(a: VideoCard, b: VideoCard): boolean {
  if (a.repo.toLowerCase() !== b.repo.toLowerCase()) return false;
  if (reelKey(a) === reelKey(b)) return true;
  if (a.title.trim() && a.title.trim() === b.title.trim()) return true;
  const most = Math.max(a.stars, b.stars);
  return most > 0 && Math.abs(a.stars - b.stars) / most < 0.02;
}

/**
 * Never in the opening reels, however many stars they have: piracy tools and
 * malware collections. They stay in the feed, further down.
 */
const NOT_FEATURED = new Set(["massgravel/microsoft-activation-scripts"]);
const MALWARE_NAME =
  /malware|virus|ransomware|keylogger|stealer|botnet|rootkit|trojan|crack(?:ed|s)?\b|activat(?:or|ion-scripts)/i;

export function isFeaturable(card: { owner: string; repo: string }): boolean {
  return !NOT_FEATURED.has(reelKey(card)) && !MALWARE_NAME.test(card.repo);
}

/** The card a video's own data makes, for a video opened by link. */
export function cardOf(video: VideoArtifact): VideoCard {
  return {
    owner: video.meta.owner,
    repo: video.meta.repo,
    title: video.plan.title,
    opening: video.plan.beats[0]?.narration ?? "",
    durationSeconds: Math.round(video.timing.DURATION),
    stars: video.meta.stars,
    language: video.meta.language,
    createdAt: video.createdAt,
  };
}
