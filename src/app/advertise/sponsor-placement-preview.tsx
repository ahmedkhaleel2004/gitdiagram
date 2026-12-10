"use client";

import { useCallback, useRef, useState, type CSSProperties } from "react";
import { preload } from "react-dom";
import { Expand } from "lucide-react";
import { Highlight } from "./placement-highlight";
import type { SponsorSurface } from "./sponsor-content";
import styles from "./sponsor-placement-preview.module.css";
import { readyLazy } from "~/components/ready-lazy";

type Preview = SponsorSurface["preview"];
type Theme = "light" | "dark";

const loadLightbox = () =>
  import("./sponsor-placement-lightbox").then((module) => module.default);
// Mounted on the first open (its chunk is fetched on hover or focus first).
const SponsorPlacementLightbox = readyLazy(
  loadLightbox,
  "SponsorPlacementLightbox",
);

/** The phone crop takes over at the page's phone layout. */
const PHONE_MEDIA = "(max-width: 760px)";

const themeClass = (theme: Theme) =>
  theme === "light" ? styles.themeLight : styles.themeDark;

/**
 * The card's picture of a placement in one theme: the whole page on wider
 * screens, a phone-width crop around the slot on phones (readable there),
 * with the slot outlined in purple. Small pictures, fetched with the page
 * (both themes, at low priority), so a card is never an empty frame when
 * it scrolls into view.
 */
function PlacementThumb({
  preview,
  theme,
  onReady,
}: {
  preview: Preview;
  theme: Theme;
  onReady: () => void;
}) {
  const dark = theme === "dark";
  // An image the browser finished before hydration never fires onLoad.
  const ref = useCallback(
    (image: HTMLImageElement | null) => {
      if (image?.complete && image.naturalWidth > 0) onReady();
    },
    [onReady],
  );
  return (
    <span className={`${styles.thumbPicture} ${themeClass(theme)}`}>
      <picture>
        <source
          media={PHONE_MEDIA}
          srcSet={dark ? preview.phone.darkSrc : preview.phone.src}
          width={preview.phone.width}
          height={preview.phone.height}
        />
        <img
          ref={ref}
          src={dark ? preview.card.darkSrc : preview.card.src}
          alt=""
          width={preview.width}
          height={preview.height}
          loading="eager"
          fetchPriority="low"
          decoding="async"
          onLoad={onReady}
          onError={onReady}
        />
      </picture>
      <Highlight
        picture={preview}
        className={`${styles.thumbHighlight} ${styles.wide}`}
      />
      <Highlight
        picture={preview.phone}
        className={`${styles.thumbHighlight} ${styles.narrow}`}
      />
    </span>
  );
}

export function SponsorPlacementPreview({
  name,
  preview,
}: Pick<SponsorSurface, "name" | "preview">) {
  const [instant, setInstant] = useState(false);
  const [open, setOpen] = useState(false);
  // Once opened, the lightbox stays mounted so it can animate closed.
  const [opened, setOpened] = useState(false);
  const [thumbReady, setThumbReady] = useState(false);
  const markThumbReady = useCallback(() => setThumbReady(true), []);
  const triggerRef = useRef<HTMLButtonElement>(null);

  function preloadImage() {
    void SponsorPlacementLightbox.preload();
    const dark = document.documentElement.classList.contains("dark");
    preload(dark ? preview.darkSrc : preview.src, { as: "image" });
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-label={`View placement: ${name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-state={open ? "open" : "closed"}
        onClick={(event) => {
          setInstant(event.detail === 0);
          setOpened(true);
          setOpen(true);
        }}
        onPointerEnter={preloadImage}
        onFocus={preloadImage}
      >
        <span
          className={styles.thumb}
          data-ready={thumbReady || undefined}
          style={
            {
              "--wide-ratio": `${preview.width} / ${preview.height}`,
              "--narrow-ratio": `${preview.phone.width} / ${preview.phone.height}`,
            } as CSSProperties
          }
        >
          <PlacementThumb
            preview={preview}
            theme="light"
            onReady={markThumbReady}
          />
          <PlacementThumb
            preview={preview}
            theme="dark"
            onReady={markThumbReady}
          />
        </span>
        <span className={styles.triggerLabel}>
          <Expand aria-hidden="true" />
          View the whole page
        </span>
      </button>
      {opened && (
        <SponsorPlacementLightbox
          name={name}
          preview={preview}
          open={open}
          onOpenChange={setOpen}
          instant={instant}
          setInstant={setInstant}
          triggerRef={triggerRef}
        />
      )}
    </>
  );
}
