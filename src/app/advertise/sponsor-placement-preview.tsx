"use client";

import Image from "next/image";
import { useCallback, useState, type CSSProperties } from "react";
import { preload } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUpRight, Expand, X } from "lucide-react";
import { useScrimKey } from "~/components/e6/scrim";
import type { SponsorSurface } from "./sponsor-content";
import styles from "./sponsor-placement-preview.module.css";

type Preview = SponsorSurface["preview"];
type Theme = "light" | "dark";

/** The phone crop takes over at the page's phone layout. */
const PHONE_MEDIA = "(max-width: 760px)";

const themeClass = (theme: Theme) =>
  theme === "light" ? styles.themeLight : styles.themeDark;

function Highlight({
  picture,
  className,
}: {
  picture: { width: number; height: number; highlight: Preview["highlight"] };
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox={`0 0 ${picture.width} ${picture.height}`}
      aria-hidden="true"
    >
      <rect
        {...picture.highlight}
        rx="10"
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/**
 * The card's picture of a placement in one theme: the whole page on wider
 * screens, a phone-width crop around the slot on phones (readable there),
 * with the slot outlined in purple. Lazy, so only the theme on show loads.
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
          src={dark ? preview.darkSrc : preview.src}
          alt=""
          width={preview.width}
          height={preview.height}
          loading="lazy"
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
  const [imageReady, setImageReady] = useState(false);
  const [thumbReady, setThumbReady] = useState(false);
  const markThumbReady = useCallback(() => setThumbReady(true), []);
  const scrimKey = useScrimKey();

  function preloadImage() {
    const dark = document.documentElement.classList.contains("dark");
    preload(dark ? preview.darkSrc : preview.src, { as: "image" });
  }

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button
          type="button"
          className={styles.trigger}
          aria-label={`View placement: ${name}`}
          onClick={(event) => setInstant(event.detail === 0)}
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
            <span className={styles.wide}>View placement</span>
            <span className={styles.narrow}>View the whole page</span>
          </span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay
          key={scrimKey}
          className={`e6-scrim ${styles.overlay}`}
          data-e6-scrim="lightbox"
          data-instant={instant || undefined}
        />
        <Dialog.Content
          className={styles.dialog}
          data-instant={instant || undefined}
          onEscapeKeyDown={() => setInstant(true)}
          style={
            {
              "--preview-ratio": preview.width / preview.height,
            } as CSSProperties
          }
        >
          <div className={styles.heading}>
            <Dialog.Title className={styles.title}>{name}</Dialog.Title>
            <div className={styles.headingActions}>
              {(["light", "dark"] as const).map((theme) => (
                <a
                  key={theme}
                  className={`${styles.fullSize} ${themeClass(theme)}`}
                  href={theme === "dark" ? preview.darkSrc : preview.src}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open full size
                  <ArrowUpRight aria-hidden="true" />
                </a>
              ))}
              <Dialog.Close
                className={styles.close}
                aria-label="Close preview"
                onClick={() => setInstant(true)}
              >
                <X aria-hidden="true" />
              </Dialog.Close>
            </div>
          </div>
          <Dialog.Description className="sr-only">
            {preview.caption} Press Escape or the close button to close.
          </Dialog.Description>
          {!imageReady && (
            <span className={styles.loading} role="status">
              Loading preview…
            </span>
          )}
          <div
            className={styles.imageStage}
            data-ready={imageReady || undefined}
          >
            {(["light", "dark"] as const).map((theme) => (
              <div key={theme} className={themeClass(theme)}>
                <Image
                  src={theme === "dark" ? preview.darkSrc : preview.src}
                  alt={preview.alt}
                  width={preview.width}
                  height={preview.height}
                  className={styles.image}
                  loading="lazy"
                  onLoad={() => setImageReady(true)}
                  onError={() => setImageReady(true)}
                  unoptimized
                />
                <Highlight picture={preview} className={styles.highlight} />
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
