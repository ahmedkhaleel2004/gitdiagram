"use client";

import Image from "next/image";
import { useState, type CSSProperties } from "react";
import { preload } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUpRight, Expand, X } from "lucide-react";
import type { SponsorSurface } from "./sponsor-content";
import styles from "./sponsor-placement-preview.module.css";

export function SponsorPlacementPreview({
  name,
  preview,
}: Pick<SponsorSurface, "name" | "preview">) {
  const [instant, setInstant] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const [thumbReady, setThumbReady] = useState(false);

  function preloadImage() {
    preload(preview.src, { as: "image" });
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
          <span className={styles.thumb} data-ready={thumbReady || undefined}>
            <Image
              src={preview.src}
              alt=""
              width={preview.width}
              height={preview.height}
              sizes="(max-width: 760px) 90vw, 360px"
              // Eager but last in line: the page reads complete as it
              // scrolls, and the full-size view opens from the cache.
              loading="eager"
              fetchPriority="low"
              onLoad={() => setThumbReady(true)}
              onError={() => setThumbReady(true)}
              unoptimized
            />
            <svg
              className={styles.thumbHighlight}
              viewBox={`0 0 ${preview.width} ${preview.height}`}
              aria-hidden="true"
            >
              <rect
                {...preview.highlight}
                rx="10"
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </span>
          <span className={styles.triggerLabel}>
            <Expand aria-hidden="true" />
            View placement
          </span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay
          className={styles.overlay}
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
              <a
                className={styles.fullSize}
                href={preview.src}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open full size
                <ArrowUpRight aria-hidden="true" />
              </a>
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
            <Image
              src={preview.src}
              alt={preview.alt}
              width={preview.width}
              height={preview.height}
              className={styles.image}
              loading="eager"
              onLoad={() => setImageReady(true)}
              onError={() => setImageReady(true)}
              unoptimized
            />
            <svg
              className={styles.highlight}
              viewBox={`0 0 ${preview.width} ${preview.height}`}
              aria-hidden="true"
            >
              <rect
                {...preview.highlight}
                rx="10"
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
