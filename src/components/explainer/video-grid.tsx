"use client";

import { useState } from "react";
import Link from "next/link";
import { Play, Star } from "lucide-react";
import type { VideoCard } from "~/features/explainer/catalog-types";
import { videoFileUrl } from "~/features/explainer/file-url";
import { formatCompact } from "~/lib/format";
import styles from "./video-grid.module.css";

/**
 * A teaser that reads as one: the stored opening is a script's first line and
 * can stop on a comma, so a dangling clause ends in an ellipsis instead.
 */
export function teaserText(opening: string) {
  const text = opening.trim().replace(/\s+/g, " ");
  if (!text || /[.!?…]["')\]]?$/.test(text)) return text;
  return `${text.replace(/[\s,;:–—-]+$/, "")}…`;
}

function formatDuration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Poster({ card }: { card: VideoCard }) {
  const [failed, setFailed] = useState(false);
  const src = videoFileUrl(card, "still");
  return (
    <div className={styles.poster}>
      {failed ? (
        <div className={styles.fallback} aria-hidden="true">
          {card.title}
        </div>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- posters are stored renders, already sized
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          // An image that failed before hydration never fires onError.
          ref={(image) => {
            if (image?.complete && image.naturalWidth === 0) setFailed(true);
          }}
          onError={() => setFailed(true)}
        />
      )}
      {/* In the corner, clear of the frame's own words. */}
      <span className={styles.play}>
        <Play aria-hidden="true" fill="currentColor" />
        <span className="sr-only">Play, </span>
        {formatDuration(card.durationSeconds)}
      </span>
    </div>
  );
}

/** Poster cards for every stored explainer video. */
export function VideoGrid({ cards }: { cards: VideoCard[] }) {
  if (!cards.length)
    return (
      <p className={styles.empty}>
        No videos yet. Open any repository on GitDiagram and press Video.
      </p>
    );
  return (
    <ul className={styles.grid}>
      {cards.map((card, index) => (
        <li
          key={`${card.owner}/${card.repo}`}
          style={{ animationDelay: `${Math.min(index, 9) * 35}ms` }}
          className={styles.item}
        >
          <Link
            href={`/${card.owner.toLowerCase()}/${card.repo.toLowerCase()}/video`}
            className={`e6-card ${styles.card}`}
          >
            <Poster card={card} />
            <div className={styles.body}>
              <div className={styles.repo} title={`${card.owner}/${card.repo}`}>
                <span className={styles.owner}>{card.owner}/</span>
                <strong>{card.repo}</strong>
              </div>
              {card.opening && (
                <p className={styles.opening}>{teaserText(card.opening)}</p>
              )}
              <div className={styles.facts}>
                {card.stars > 0 && (
                  <span>
                    <Star size={12} aria-hidden="true" />
                    {formatCompact(card.stars).toLowerCase()}
                  </span>
                )}
                {card.language && <span>{card.language}</span>}
              </div>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
