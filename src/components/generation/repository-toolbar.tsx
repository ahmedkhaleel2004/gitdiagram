"use client";

import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowUpRight,
  ChevronDown,
  Clapperboard,
  Ellipsis,
  Info,
  RotateCcw,
} from "lucide-react";
import { GitHubIcon } from "~/components/icons/github-icon";
import type { ExportableDiagram } from "./diagram-export";
import { DiagramExport, ExportOptions } from "./diagram-export";
import { EditInMermaid } from "./edit-in-mermaid";
import { NewBadge } from "~/components/new-badge";
import styles from "./workspace.module.css";

export function RepositoryToolbar({
  repository,
  diagram,
  historyId,
  historyVisible,
  toggleHistory,
  closeHistory,
  infoPanel,
  onRegenerate,
  regenerateDisabled,
  regenerateRef,
  getDiagram,
  pending,
  video,
  readme,
  narrow = false,
}: {
  repository: string;
  diagram: string;
  historyId: string;
  historyVisible: boolean;
  toggleHistory: () => void;
  closeHistory: () => void;
  /** What Info shows, in a panel under the keys. */
  infoPanel: ReactNode;
  onRegenerate: () => void;
  regenerateDisabled: boolean;
  regenerateRef: RefObject<HTMLButtonElement | null>;
  getDiagram: () => ExportableDiagram | null;
  pending: boolean;
  video?: { id: string; open: boolean; toggle: () => void };
  readme?: { owner: string; repo: string };
  /** A phone: Video, then everything else under More. */
  narrow?: boolean;
}) {
  const [owner, name] = repository.split("/");
  const infoKeyRef = useRef<HTMLButtonElement>(null);
  // On a phone with a video, Info is a row in More: focus goes back there.
  const infoOpener = narrow && video ? regenerateRef : infoKeyRef;
  const infoKey = (
    <button
      ref={infoKeyRef}
      type="button"
      className={styles.actionButton}
      disabled={pending}
      aria-expanded={historyVisible}
      aria-controls={historyId}
      onClick={toggleHistory}
    >
      Info <ChevronDown size={13} aria-hidden="true" />
    </button>
  );
  return (
    <div
      className={styles.resultToolbar}
      data-video={Boolean(video)}
      data-narrow={narrow}
    >
      <div className={styles.identity}>
        <p className={styles.kicker}>
          <GitHubIcon width={12} height={12} aria-hidden="true" />
          Architecture diagram
        </p>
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
      </div>
      <div className={styles.actions}>
        {video && (
          <button
            type="button"
            // On a phone, Explore (under the diagram) is the purple key and
            // the header already says Videos are new: Video stays quiet.
            className={`${styles.actionButton} ${narrow ? "" : styles.primary} ${styles.videoToggle}`}
            aria-expanded={video.open}
            aria-controls={video.id}
            onClick={video.toggle}
          >
            <Clapperboard size={15} aria-hidden="true" />
            {video.open ? "Hide video" : "Video"}
            {!video.open && !narrow && (
              <NewBadge className={styles.videoBadge} />
            )}
          </button>
        )}
        {narrow ? (
          <>
            {!video && infoKey}
            <MoreMenu
              triggerRef={regenerateRef}
              disabled={pending}
              repository={repository}
              diagram={diagram}
              getDiagram={getDiagram}
              readme={readme}
              info={
                video
                  ? {
                      id: historyId,
                      open: historyVisible,
                      toggle: toggleHistory,
                    }
                  : undefined
              }
              onRegenerate={onRegenerate}
              regenerateDisabled={regenerateDisabled}
            />
          </>
        ) : (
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
              repository={repository}
              diagram={diagram}
              disabled={pending}
            />
            {/* Example diagrams can't be regenerated: no key for it. */}
            {!regenerateDisabled && (
              <button
                ref={regenerateRef}
                type="button"
                className={`${styles.actionButton} ${styles.regenerate}`}
                disabled={pending}
                onClick={onRegenerate}
              >
                <RotateCcw size={14} aria-hidden="true" /> Regenerate
              </button>
            )}
          </>
        )}
        <InfoPanel
          id={historyId}
          open={historyVisible}
          opener={infoOpener}
          toggle={infoKeyRef}
          onClose={closeHistory}
        >
          {infoPanel}
        </InfoPanel>
      </div>
    </div>
  );
}

/**
 * Info: a panel under the keys, over the diagram. Escape, a press outside
 * it, or opening Export or More closes it (they close the same way).
 */
function InfoPanel({
  id,
  open,
  opener,
  toggle,
  onClose,
  children,
}: {
  id: string;
  open: boolean;
  /** Where focus goes back to after Escape. */
  opener: RefObject<HTMLButtonElement | null>;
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
    if (focusOpener) opener.current?.focus();
  });
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panel.current?.contains(target)) return;
      if (toggle.current?.contains(target)) return;
      close(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") close(true);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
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

/** The phone's More: Info, the exports, Edit in Mermaid and Regenerate. */
function MoreMenu({
  triggerRef,
  disabled,
  repository,
  diagram,
  getDiagram,
  readme,
  info,
  onRegenerate,
  regenerateDisabled,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled: boolean;
  repository: string;
  diagram: string;
  getDiagram: () => ExportableDiagram | null;
  readme?: { owner: string; repo: string };
  info?: { id: string; open: boolean; toggle: () => void };
  onRegenerate: () => void;
  regenerateDisabled: boolean;
}) {
  const [opened, setOpen] = useState(false);
  // A run starting on the page closes it.
  const open = opened && !disabled;
  const container = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, triggerRef]);

  return (
    <div className={styles.moreControl} ref={container}>
      {/* The page under the open menu steps back: nothing peeks out around
          it, and a tap there only closes it. */}
      <div
        className={styles.menuScrim}
        data-open={open}
        aria-hidden="true"
        onClick={() => setOpen(false)}
      />
      <button
        ref={triggerRef}
        type="button"
        className={styles.actionButton}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={16} aria-hidden="true" /> More
      </button>
      <div
        id={id}
        className={`${styles.exportMenu} ${styles.moreMenu}`}
        role="group"
        aria-label="More actions"
        data-open={open}
        aria-hidden={!open}
        inert={!open}
      >
        {info && (
          <button
            type="button"
            className={styles.menuRow}
            aria-expanded={info.open}
            aria-controls={info.id}
            onClick={() => {
              setOpen(false);
              info.toggle();
            }}
          >
            <Info size={16} aria-hidden="true" />
            <span className={styles.menuRowText}>
              <span>{info.open ? "Hide info" : "Info"}</span>
              <small>Files read, parts, when it was made.</small>
            </span>
          </button>
        )}
        <p className={styles.menuLabel}>Export</p>
        <ExportOptions
          repository={repository}
          diagram={diagram}
          getDiagram={getDiagram}
          readme={readme}
        />
        <div className={styles.menuRows}>
          <EditInMermaid
            repository={repository}
            diagram={diagram}
            disabled={disabled}
            variant="row"
          />
          {/* Example diagrams can't be regenerated: no key for it, as on
              a desktop. */}
          {!regenerateDisabled && (
            <button
              type="button"
              className={styles.menuRow}
              onClick={() => {
                setOpen(false);
                onRegenerate();
              }}
            >
              <RotateCcw size={16} aria-hidden="true" />
              <span className={styles.menuRowText}>
                <span>Regenerate</span>
                <small>Draws it again from the latest code.</small>
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
