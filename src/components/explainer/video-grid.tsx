"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { IntentLink } from "~/components/intent-link";
import { Play, Star } from "lucide-react";
import { RepoName } from "~/components/e6/repo-name";
import type { FoldedItem } from "~/features/browse/renames";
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
 * Exact blank-still check on sampled RGBA bytes: computes each pixel's exact
 * floating-point luma into a Float64Array (sorted natively without copying)
 * and checks whether fewer than BLANK_INK_SHARE pixels differ by > 40 from the
 * median paper shade.
 */
export function looksBlankFromRgba(data: Uint8ClampedArray): boolean {
  const totalPixels = data.length >>> 2;
  if (totalPixels === 0) return true;
  const shades = new Float64Array(totalPixels);
  for (let pixel = 0, index = 0; index < data.length; pixel++, index += 4) {
    shades[pixel] =
      0.299 * data[index]! +
      0.587 * data[index + 1]! +
      0.114 * data[index + 2]!;
  }
  shades.sort();
  const paper = shades[totalPixels >> 1]!;
  let ink = 0;
  for (let pixel = 0; pixel < totalPixels; pixel++) {
    if (Math.abs(shades[pixel]! - paper) > 40) ink += 1;
  }
  return ink / totalPixels < BLANK_INK_SHARE;
}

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
    return looksBlankFromRgba(data);
  } catch {
    return false;
  }
}

/** The repository's own title card: under every still, and for one that is missing or blank. */
function TitlePoster({ card }: { card: VideoCard }) {
  return (
    <div className={styles.titlePoster} aria-hidden="true">
      <span className={styles.titleOwner}>{card.owner}/</span>
      <span className={styles.titleRepo}>
        {/* A long name breaks after its own separators, not mid-word. */}
        {card.repo.split(/(?<=[-_.])/).map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
      </span>
      {card.language && (
        <span className={styles.titleLanguage}>{card.language}</span>
      )}
    </div>
  );
}

/** How far below the window stills start loading: about two rows ahead. */
const AHEAD = "0px 0px 600px 0px";

/** Whether `element` is on screen or within a couple of rows of it. */
function useNear(element: React.RefObject<HTMLElement | null>, eager: boolean) {
  const [near, setNear] = useState(eager);
  useEffect(() => {
    const target = element.current;
    if (near || !target) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: AHEAD },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [element, near]);
  return near;
}

/**
 * A video's still over its own title card: the card shows at once and
 * stays when the still is missing or blank; the still fades in over it once
 * it has loaded, fetched a couple of rows before it scrolls into view.
 */
function Poster({ card, eager }: { card: VideoCard; eager: boolean }) {
  const [state, setState] = useState<"loading" | "shown" | "title">("loading");
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box, eager);
  const src = videoFileUrl(card, "still");
  const settle = (image: HTMLImageElement) =>
    setState(image.naturalWidth === 0 || looksBlank(image) ? "title" : "shown");
  return (
    <div ref={box} className={styles.poster} data-state={state}>
      <TitlePoster card={card} />
      {near && state !== "title" && (
        // eslint-disable-next-line @next/next/no-img-element -- posters are stored renders, already sized
        <img
          src={src}
          alt=""
          decoding="async"
          // No "high": on a slow phone six stills at high priority held
          // back the page's own CSS and fonts (first paint). Those in view
          // are raised by the browser once laid out.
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

/** Stills fetched at once (the first rows); the rest as they come near. */
const EAGER_POSTERS = 6;

/**
 * Poster cards for stored explainer videos: a grid on wide screens, compact
 * rows (still beside name, hook and length) on phones. `strip` is the watch
 * page's row of three.
 */
export function VideoGrid({
  cards,
  strip = false,
}: {
  cards: Array<VideoCard | FoldedItem<VideoCard>>;
  strip?: boolean;
}) {
  if (!cards.length)
    return (
      <p className={styles.empty}>
        No videos yet. Open any repository on GitDiagram and press Video.
      </p>
    );
  return (
    <ul className={styles.grid} data-strip={strip || undefined}>
      {cards.map((entry, index) => {
        const { item: card, formerly } =
          "item" in entry ? entry : { item: entry, formerly: undefined };
        return (
          <li
            key={`${card.owner}/${card.repo}`}
            style={{ animationDelay: `${Math.min(index, 9) * 35}ms` }}
            className={styles.item}
          >
            <IntentLink
              href={`/${card.owner.toLowerCase()}/${card.repo.toLowerCase()}/video`}
              className={`e6-card ${styles.card}`}
              title={
                formerly
                  ? `${card.owner}/${card.repo} (formerly ${formerly.username}/${formerly.repo})`
                  : `${card.owner}/${card.repo}`
              }
            >
              <Poster card={card} eager={!strip && index < EAGER_POSTERS} />
              <div className={styles.body}>
                <RepoName
                  owner={card.owner}
                  repo={card.repo}
                  title={false}
                  className={styles.repo}
                  ownerClassName={styles.owner}
                  repoClassName={styles.repoName}
                />
                {formerly && (
                  <span className={styles.formerly}>
                    formerly {formerly.username}/{formerly.repo}
                  </span>
                )}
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
                  {card.language && (
                    <span className={styles.language}>{card.language}</span>
                  )}
                </div>
              </div>
            </IntentLink>
          </li>
        );
      })}
    </ul>
  );
}
