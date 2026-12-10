"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import type { VideoCard, VideoPage } from "~/features/explainer/catalog-types";
import {
  isAliasOf,
  isFeaturable,
  reelKey,
} from "~/features/explainer/video-names";
import styles from "./explainer-video.module.css";
import { VideoGrid } from "./video-grid";

const SHOWN = 3;

/**
 * Three videos to watch next: from the most-starred, the ones in the same
 * language first, then the most-starred others. Never this repository (by
 * either of its names), never two names for one project, never a tool the
 * featured places leave out.
 */
export function pickMoreVideos(
  cards: readonly VideoCard[],
  current: VideoCard,
  count = SHOWN,
): VideoCard[] {
  const candidates: VideoCard[] = [];
  for (const card of cards) {
    if (isAliasOf(card, current) || !isFeaturable(card)) continue;
    if (candidates.some((other) => isAliasOf(other, card))) continue;
    candidates.push(card);
  }
  const language = current.language?.trim();
  const same = language
    ? candidates.filter((card) => card.language === language)
    : [];
  return [...same, ...candidates.filter((card) => !same.includes(card))].slice(
    0,
    count,
  );
}

/** The watch page's "More videos" row, under the film. */
export function MoreVideos({ current }: { current: VideoCard }) {
  const [cards, setCards] = useState<VideoCard[] | null>(null);
  // Asked once per film, however often the page around it draws.
  const key = `${reelKey(current)}:${current.createdAt}`;
  const currentCard = useEffectEvent(() => current);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/video/catalog", {
      credentials: "omit",
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error("More videos could not be loaded.");
        return response.json() as Promise<VideoPage>;
      })
      .then((page) => setCards(pickMoreVideos(page.cards, currentCard())))
      // Without them the page simply ends with the film.
      .catch(() => {
        if (!controller.signal.aborted) setCards([]);
      });
    return () => controller.abort();
  }, [key]);

  if (!cards?.length) return null;
  return (
    <section className={styles.moreVideos} aria-labelledby="more-videos">
      <div className={styles.moreVideosHead}>
        <h2 id="more-videos" className={`e6-display ${styles.moreVideosTitle}`}>
          More videos
        </h2>
        <Link href="/videos" className={styles.moreVideosAll}>
          All videos
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      <VideoGrid cards={cards} strip />
    </section>
  );
}
