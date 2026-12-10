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
  Ellipsis,
  Info,
  RotateCcw,
  X,
} from "lucide-react";
import type { GetExportableDiagram } from "./diagram-export";
import { DiagramExport, ExportOptions } from "./diagram-export";
import { EditInMermaid } from "./edit-in-mermaid";
import styles from "./workspace.module.css";
import { readyLazy } from "~/components/ready-lazy";

// The phone's More sheet (and the dialog it is made of) loads with the
// first press of More, never with the page.
const loadMoreSheet = () =>
  import("./more-sheet").then((module) => module.MoreSheet);
const MoreSheet = readyLazy(loadMoreSheet, "MoreSheet");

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
  getDiagram: GetExportableDiagram;
  pending: boolean;
  video?: { id: string; open: boolean; toggle: () => void };
  readme?: { owner: string; repo: string };
  /**
   * A phone: Video, then everything else under More. Null while the page
   * does not know yet (on its server, and as it hydrates): both, the
   * stylesheet showing the one that fits, so a phone's first paint has its
   * own keys.
   */
  narrow?: boolean | null;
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
  const narrowKeys = (
    <>
      {videoKey}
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
  );
  const wideKeys = (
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
      {videoKey}
      {/* Regenerate is a second thought, under More (as on a phone),
          on every diagram: on featured examples it says why not. */}
      <MoreMenu
        desk
        triggerRef={regenerateRef}
        disabled={pending}
        repository={repository}
        diagram={diagram}
        getDiagram={getDiagram}
        onRegenerate={onRegenerate}
        regenerateDisabled={regenerateDisabled}
      />
    </>
  );
  return (
    <div
      className={styles.resultToolbar}
      data-video={Boolean(video)}
      data-narrow={narrow ?? "auto"}
    >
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
      </div>
      <div className={styles.actions}>
        {narrow === null ? (
          <>
            <div className={styles.narrowKeys}>{narrowKeys}</div>
            <div className={styles.wideKeys}>{wideKeys}</div>
          </>
        ) : narrow ? (
          narrowKeys
        ) : (
          wideKeys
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
    // Opened from More's sheet on a phone, the page may be scrolled past
    // it: it comes into view, or it looks as if nothing happened.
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
      if (event.key === "Escape") close(true);
    }
    // Listening from the next task: React runs this before the press that
    // opened it has finished, and that press (a row in More's sheet,
    // outside the panel) must not close it again at once.
    const listen = window.setTimeout(() => {
      document.addEventListener("pointerdown", press);
      document.addEventListener("click", outside);
    });
    document.addEventListener("keydown", escape);
    return () => {
      window.clearTimeout(listen);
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

/**
 * More. On a phone: Info, the exports, Edit in Mermaid and Regenerate, in
 * a sheet from the bottom edge (MoreSheet). On a desktop (`desk`), where
 * the other keys are in the toolbar: Regenerate alone, in a small menu
 * under the key. On featured examples Regenerate is there, off, with the
 * reason under it.
 */
function MoreMenu({
  desk = false,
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
  desk?: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled: boolean;
  repository: string;
  diagram: string;
  getDiagram: GetExportableDiagram;
  readme?: { owner: string; repo: string };
  info?: { id: string; open: boolean; toggle: () => void };
  onRegenerate: () => void;
  regenerateDisabled: boolean;
}) {
  const [opened, setOpen] = useState(false);
  // A run starting on the page closes it.
  const open = opened && !disabled;
  // The phone's sheet stays mounted once opened, so it can animate closed.
  const [sheetWanted, setSheetWanted] = useState(false);
  // On a phone its code is fetched once the page is idle, so the first
  // press opens it at once (not after a round trip).
  useEffect(() => {
    if (desk || disabled) return;
    if (typeof window.requestIdleCallback === "function") {
      const idle = window.requestIdleCallback(() => void MoreSheet.preload(), {
        timeout: 4000,
      });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = window.setTimeout(() => void MoreSheet.preload(), 1500);
    return () => window.clearTimeout(timer);
  }, [desk, disabled]);
  if (open && !desk && !sheetWanted) setSheetWanted(true);
  const container = useRef<HTMLDivElement>(null);
  const id = useId();

  // The desktop menu closes on a press outside it or Escape (the phone's
  // sheet is a dialog, which does its own).
  useEffect(() => {
    if (!open || !desk) return;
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
  }, [desk, open, triggerRef]);

  // Off on featured examples, but still a key you can reach and read: it
  // says why (aria-disabled, so it keeps focus and its reason).
  const regenerateRow = (
    <button
      type="button"
      className={styles.menuRow}
      data-regenerate=""
      aria-disabled={regenerateDisabled || undefined}
      aria-describedby={`${id}-regenerate`}
      onClick={() => {
        if (regenerateDisabled) return;
        setOpen(false);
        onRegenerate();
      }}
    >
      <RotateCcw size={16} aria-hidden="true" />
      <span className={styles.menuRowText}>
        <span>Regenerate</span>
        <small id={`${id}-regenerate`} aria-hidden="true">
          {regenerateDisabled
            ? "Featured examples stay as they are."
            : "Draws it again from the latest code."}
        </small>
      </span>
    </button>
  );

  if (desk)
    return (
      <div
        className={`${styles.moreControl} ${styles.deskMore}`}
        ref={container}
      >
        <button
          ref={triggerRef}
          type="button"
          className={`${styles.actionButton} ${styles.moreKey}`}
          disabled={disabled}
          aria-label="More"
          title="More"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <Ellipsis size={17} aria-hidden="true" />
        </button>
        <div
          id={id}
          className={`${styles.exportMenu} ${styles.deskMenu}`}
          role="group"
          aria-label="More actions"
          data-open={open}
          aria-hidden={!open}
          inert={!open}
        >
          {regenerateRow}
        </div>
      </div>
    );

  return (
    <div className={styles.moreControl}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.actionButton}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        // Fetched as the finger lands, so the sheet is there for the tap.
        onPointerDown={() => void MoreSheet.preload()}
        onFocus={() => void MoreSheet.preload()}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={16} aria-hidden="true" /> More
      </button>
      {sheetWanted && (
        <MoreSheet open={open} onOpenChange={setOpen} repository={repository}>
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
                <small>Parts, connections and when it was made.</small>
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
            {regenerateRow}
          </div>
        </MoreSheet>
      )}
    </div>
  );
}
