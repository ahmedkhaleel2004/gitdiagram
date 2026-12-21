"use client";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowUpRight, ChevronDown, X } from "lucide-react";
import type { GetExportableDiagram } from "./diagram-export";
import { DiagramExport } from "./diagram-export";
import { EditInMermaid } from "./edit-in-mermaid";
import styles from "./workspace.module.css";
import { VersionPicker } from "./version-picker";
import type { DiagramVersion } from "./use-diagram-presentation";
import { RegenerateMenu } from "./regenerate-menu";
import { DiagramAge } from "./diagram-metadata";

export function RepositoryToolbar({
  repository,
  diagram,
  lastGenerated,
  historyId,
  historyVisible,
  toggleHistory,
  closeHistory,
  infoPanel,
  versions,
  selectedVersion,
  onSelectVersion,
  onRegenerate,
  regenerateDisabled,
  regenerateRef,
  getDiagram,
  pending,
  video,
  readme,
}: {
  repository: string;
  diagram: string;
  /** When the shown diagram was generated, if the page knows. */
  lastGenerated?: Date;
  historyId: string;
  historyVisible: boolean;
  toggleHistory: () => void;
  closeHistory: () => void;
  /** What Info shows, in a panel under the keys. */
  infoPanel: ReactNode;
  versions: DiagramVersion[];
  selectedVersion?: number;
  onSelectVersion: (number: number) => void;
  onRegenerate: () => void;
  regenerateDisabled: boolean;
  regenerateRef: RefObject<HTMLButtonElement | null>;
  getDiagram: GetExportableDiagram;
  pending: boolean;
  video?: {
    id: string;
    open: boolean;
    toggle: () => void;
    preload?: () => void;
  };
  readme?: { owner: string; repo: string };
}) {
  const [owner, name] = repository.split("/");
  const infoKeyRef = useRef<HTMLButtonElement>(null);
  const infoKey = (
    <button
      ref={infoKeyRef}
      type="button"
      className={`${styles.actionButton} ${styles.infoKey}`}
      disabled={pending}
      aria-expanded={historyVisible}
      aria-controls={historyId}
      onClick={toggleHistory}
    >
      Info <ChevronDown size={13} aria-hidden="true" />
    </button>
  );
  // The page's one purple key: the explainer video is the other thing the
  // page offers. A play disc sits in it; open, it holds a ✕ instead (its
  // width never changes, so the keys beside it never move).
  const videoKey = video && (
    <button
      type="button"
      className={`${styles.actionButton} ${styles.primary} ${styles.videoKey}`}
      aria-expanded={video.open}
      aria-controls={video.id}
      aria-label={video.open ? "Hide video" : "Video"}
      onPointerEnter={video.preload}
      onFocus={video.preload}
      onClick={video.toggle}
    >
      <span className={styles.playDisc} aria-hidden="true">
        {video.open ? (
          <X size={11} strokeWidth={3} />
        ) : (
          <svg viewBox="0 0 12 12" width="12" height="12">
            <path d="M3.6 2.2v7.6a.6.6 0 0 0 .9.5l6.2-3.8a.6.6 0 0 0 0-1L4.5 1.7a.6.6 0 0 0-.9.5Z" />
          </svg>
        )}
      </span>
      Video
    </button>
  );
  const keys = (
    <>
      {infoKey}
      <DiagramExport
        repository={repository}
        diagram={diagram}
        getDiagram={getDiagram}
        disabled={pending}
        readme={readme}
      />
      <EditInMermaid
        isPublic={Boolean(readme)}
        repository={repository}
        diagram={diagram}
        disabled={pending}
      />
      {videoKey}
      <RegenerateMenu
        triggerRef={regenerateRef}
        disabled={pending}
        onRegenerate={onRegenerate}
        regenerateDisabled={regenerateDisabled}
      />
    </>
  );
  return (
    <div className={styles.resultToolbar} data-video={Boolean(video)}>
      <div className={styles.identity}>
        <h1 className={styles.repositoryTitle}>
          <a
            href={`https://github.com/${repository}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className={styles.owner}>{owner}</span>
            <span className={styles.slash}>/</span>
            <wbr />
            <span className={styles.name}>{name}</span>
            <ArrowUpRight
              className={styles.titleArrow}
              size={18}
              strokeWidth={2.2}
              aria-hidden="true"
            />
          </a>
        </h1>
        <DiagramAge date={lastGenerated} />
      </div>
      <div className={styles.actions}>
        {keys}
        <InfoPanel
          id={historyId}
          open={historyVisible}
          toggle={infoKeyRef}
          onClose={closeHistory}
        >
          {versions.length > 1 && historyVisible && (
            <VersionPicker
              versions={versions}
              selected={selectedVersion}
              onSelect={(number) => {
                onSelectVersion(number);
                closeHistory();
                infoKeyRef.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {infoPanel}
        </InfoPanel>
      </div>
    </div>
  );
}

/**
 * Info: a panel under the keys, over the diagram. Escape, a press outside
 * it, or opening Export or Regenerate closes it (they close the same way).
 */
function InfoPanel({
  id,
  open,
  toggle,
  onClose,
  children,
}: {
  id: string;
  open: boolean;
  /** The Info key, which toggles it itself. */
  toggle: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Under its key, as far right as the keys reach, growing from the key.
  useLayoutEffect(() => {
    const element = panel.current;
    const key = toggle.current;
    if (!open || !element || !key) return;
    const room = key.parentElement?.clientWidth ?? 0;
    const left = Math.max(
      0,
      Math.min(key.offsetLeft, room - element.offsetWidth),
    );
    element.style.setProperty("--info-left", `${left}px`);
    element.style.setProperty(
      "--info-origin",
      `${key.offsetLeft - left + key.offsetWidth / 2}px`,
    );
  }, [open, toggle]);
  const close = useEffectEvent((focusOpener: boolean) => {
    onClose();
    if (focusOpener) toggle.current?.focus();
  });
  useEffect(() => {
    if (!open) return;
    const element = panel.current;
    const box = element?.getBoundingClientRect();
    if (element && box && (box.top < 0 || box.top > window.innerHeight - 80))
      element.scrollIntoView({
        block: "start",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    function outside(event: Event) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panel.current?.contains(target)) return;
      if (toggle.current?.contains(target)) return;
      close(false);
    }
    // A finger that lands outside may only be scrolling the page: Info
    // closes on a tap there (a click), never on the touch itself.
    function press(event: PointerEvent) {
      if (event.pointerType !== "touch") outside(event);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) close(true);
    }
    document.addEventListener("pointerdown", press);
    document.addEventListener("click", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", press);
      document.removeEventListener("click", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, toggle]);
  return (
    <div
      ref={panel}
      id={id}
      role="region"
      aria-label="Info"
      className={styles.infoPanel}
      data-open={open}
      aria-hidden={!open}
      inert={!open}
    >
      {children}
    </div>
  );
}
