"use client";

import Image from "next/image";
import { useState, type CSSProperties, type RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUpRight, X } from "lucide-react";
import { useScrimKey } from "~/components/e6/scrim";
import { Highlight } from "./placement-highlight";
import type { SponsorSurface } from "./sponsor-content";
import styles from "./sponsor-placement-preview.module.css";

type Theme = "light" | "dark";

const themeClass = (theme: Theme) =>
  theme === "light" ? styles.themeLight : styles.themeDark;

/**
 * The placement's whole page, large, in a lightbox. Its own chunk: the
 * dialog loads when a visitor first reaches for a preview, not with the page.
 */
export default function SponsorPlacementLightbox({
  name,
  preview,
  open,
  onOpenChange,
  instant,
  setInstant,
  triggerRef,
}: Pick<SponsorSurface, "name" | "preview"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instant: boolean;
  setInstant: (instant: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const [imageReady, setImageReady] = useState(false);
  const scrimKey = useScrimKey();

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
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
          onCloseAutoFocus={(event) => {
            // The trigger lives outside this chunk; hand focus back to it.
            event.preventDefault();
            triggerRef.current?.focus();
          }}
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
