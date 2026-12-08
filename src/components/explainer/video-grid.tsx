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

/** Share of a still's pixels that stand out from its paper (ink, keys). */
const BLANK_INK_SHARE = 0.006;
const SAMPLE = { width: 96, height: 54 };

/**
 * Whether a still is all background: a film whose first frame had not drawn
 * yet. Measured on a small copy: the share of pixels far from the paper's
 * own shade. A still that cannot be read is taken as it is.
 */
function looksBlank(image: HTMLImageElement): boolean {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE.width;
    canvas.height = SAMPLE.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    context.drawImage(image, 0, 0, SAMPLE.width, SAMPLE.height);
    const { data } = context.getImageData(0, 0, SAMPLE.width, SAMPLE.height);
    const shades: number[] = [];
    for (let index = 0; index < data.length; index += 4)
      shades.push(
        0.299 * data[index]! +
          0.587 * data[index + 1]! +
          0.114 * data[index + 2]!,
      );
    const paper = [...shades].sort((a, b) => a - b)[shades.length >> 1]!;
    const ink = shades.filter((shade) => Math.abs(shade - paper) > 40).length;
    return ink / shades.length < BLANK_INK_SHARE;
  } catch {
    return false;
  }
}

/** The repository's own title card, for a still that is missing or blank. */
function TitlePoster({ card }: { card: VideoCard }) {
  return (
    <div className={styles.titlePoster} aria-hidden="true">
      <span className={styles.titleOwner}>{card.owner}/</span>
      <span className={styles.titleRepo}>{card.repo}</span>
      {card.language && (
        <span className={styles.titleLanguage}>{card.language}</span>
      )}
    </div>
  );
}

function Poster({ card }: { card: VideoCard }) {
  const [state, setState] = useState<"loading" | "shown" | "title">("loading");
  const src = videoFileUrl(card, "still");
  const settle = (image: HTMLImageElement) =>
    setState(image.naturalWidth === 0 || looksBlank(image) ? "title" : "shown");
  return (
    <div className={styles.poster} data-state={state}>
      {/* While the still loads: the repository's name on the film's paper. */}
      {state === "loading" && (
        <span className={styles.posterName} aria-hidden="true">
          <span>{card.repo}</span>
        </span>
      )}
      {state === "title" ? (
        <TitlePoster card={card} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- posters are stored renders, already sized
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          // An image that settled before hydration never fires its events.
          ref={(image) => {
            if (image?.complete && state === "loading") settle(image);
          }}
          onLoad={(event) => settle(event.currentTarget)}
          onError={() => setState("title")}
        />
      )}
      {/* Under the pointer: a small play key in the corner, off the
          frame's own words. */}
      <span className={styles.hoverPlay} aria-hidden="true">
        <Play fill="currentColor" />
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
                <p className={styles.opening} title={card.opening.trim()}>
                  {teaserText(card.opening)}
                </p>
              )}
              <div className={styles.facts}>
                {/* The length here, not over the poster's own words. */}
                <span className={styles.length}>
                  <Play aria-hidden="true" fill="currentColor" />
                  <span className="sr-only">Play, </span>
                  {formatDuration(card.durationSeconds)}
                </span>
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
