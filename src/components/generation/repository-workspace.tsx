"use client";

import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { noteOnScreen } from "~/features/diagram/open-timing";
import type { DiagramStreamState } from "~/features/diagram/types";
import { SponsorSlot } from "~/components/sponsor-slot";
import { cn } from "~/lib/utils";
import type { FirstDrawing } from "~/features/diagram/first-drawing";
import { DiagramPoster } from "./diagram-poster";
import { GenerationActivity } from "./generation-activity";
import { CONNECTIONS_ID } from "./readout-ids";
import { InfoFacts } from "./diagram-metadata";
import { Glide } from "./glide";
import { GenerationFeedback } from "./generation-feedback";
import { RepositorySource } from "./repository-source";
import { RepositoryToolbar } from "./repository-toolbar";
import { useDiagramPresentation } from "./use-diagram-presentation";
import { FINE_POINTER, useDiagramMedia } from "~/hooks/use-diagram-media";
import styles from "./workspace.module.css";
// The viewer is part of the page's own code (it was preloaded with it
// anyway): loaded apart, it suspended on its first draw after a click
// between pages and React held the reveal ~300 ms. Mermaid and ELK still
// load only when a diagram has no stored layout.
import DiagramViewer from "~/components/mermaid-diagram";

const MermaidChart = memo(DiagramViewer);

// Only a failed run shows it.
const GenerationAuditPanel = lazy(() =>
  import("~/components/generation-audit-panel").then((module) => ({
    default: module.GenerationAuditPanel,
  })),
);

export function RepositoryWorkspace({
  repository,
  state,
  loading,
  lastGenerated,
  onRegenerate,
  onCancel,
  onRenderError,
  onDrawAgain,
  regenerateDisabled = false,
  recovery,
  video,
  preloadVideoPlayer,
  readme,
  overviewBelow = false,
  publicDiagram = null,
  publicLayout = null,
  firstDrawing = null,
}: {
  repository: string;
  state: DiagramStreamState;
  loading: boolean;
  lastGenerated?: Date;
  onRegenerate: () => void;
  onCancel: () => void;
  onRenderError: (message: string) => void;
  /** Clears a render failure, to draw the same diagram again. */
  onDrawAgain: () => void;
  regenerateDisabled?: boolean;
  recovery?: ReactNode;
  /** Optional explainer video panel; the diagram stays the default view. */
  video?: ReactNode;
  /** Load just the player code on intent. Media waits for the click. */
  preloadVideoPlayer?: () => void;
  /** A stored public diagram, which the Export menu offers for READMEs. */
  readme?: { owner: string; repo: string };
  /**
   * The page shows the stored diagram's overview under the workspace, so
   * Info leaves it out (until a new run on the page replaces it).
   */
  overviewBelow?: boolean;
  /**
   * The diagram the page was served from the public store, if any: only
   * that one's layout is kept in the browser (layout-cache.ts). Anything
   * else (a private diagram, a new run) is laid out afresh every time.
   */
  publicDiagram?: string | null;
  /** Where `publicDiagram`'s layout is stored (stored-layout.ts). */
  publicLayout?: string | null;
  /**
   * `publicDiagram`'s first drawing (first-drawing.ts): the server draws it
   * into the page (diagram-poster.tsx) and the viewer takes over from it.
   */
  firstDrawing?: FirstDrawing | null;
}) {
  const {
    presented,
    versions,
    viewingPrevious,
    selectVersion,
    result,
    layers,
    ready,
    active,
    failed,
    toolbarVisible,
    hasGeneration,
    workVisible,
    opening,
    announcement,
    renderFailed,
    candidateKey,
    complete,
    fail,
    engineFailed,
    drawAgain,
  } = useDiagramPresentation(
    state,
    loading,
    lastGenerated,
    onRenderError,
    onDrawAgain,
  );
  // A phone back online draws the diagram it could not.
  const drawOnline = useEffectEvent(drawAgain);
  useEffect(() => {
    if (!engineFailed) return;
    const online = () => drawOnline();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [engineFailed]);
  // What a visitor waiting for a new diagram has on screen (open-timing.ts).
  const hasWords = state.startedAt !== undefined && Boolean(state.explanation);
  const hasPicture = presented?.state.startedAt !== undefined;
  useEffect(() => {
    if (hasWords) noteOnScreen("content");
    if (hasPicture) noteOnScreen("picture");
  }, [hasWords, hasPicture]);
  // The stored diagram, drawn by the server until the viewer has drawn it
  // in its place (or a run or a failure replaces it).
  const posterShown = Boolean(firstDrawing) && !presented && !hasGeneration;
  // Whether this page's HTML came with that drawing (not a page reached
  // in the browser, which draws as it always has): read once it is in
  // place.
  const poster = useRef<HTMLDivElement>(null);
  const [drawnByServer, setDrawnByServer] = useState(false);
  useLayoutEffect(() => {
    if (poster.current?.querySelector("[data-diagram-canvas]"))
      setDrawnByServer(true);
  }, []);
  const waiting = opening && !posterShown;
  // With a mouse the diagram is explored in the page; on a touch screen it
  // is read in the page and explored full screen.
  const finePointer = useDiagramMedia(FINE_POINTER);
  const [expanded, setExpanded] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const videoId = useId();
  const videoVisible = Boolean(video) && toolbarVisible && showVideo;
  const workspace = useRef<HTMLElement>(null);
  const slab = useRef<HTMLDivElement>(null);
  const work = useRef<HTMLDivElement>(null);
  const regenerate = useRef<HTMLButtonElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const focusRun = useRef(false);
  const focusResult = useRef(false);
  const historyId = useId();
  const historyVisible = toolbarVisible && showHistory;
  const showStoredReadout =
    state.startedAt === undefined ||
    (viewingPrevious && presented?.state.startedAt === undefined && !active);
  const storedOverviewBelow = overviewBelow && showStoredReadout;
  // Nothing is stored here, as far as the page knows: a run is next, and
  // its slab is there from the start instead of taking the place of another.
  const beforeRun = waiting && !toolbarVisible;
  const runSlab = !presented && (hasGeneration || beforeRun);
  const workOpen = workVisible || beforeRun;
  // The run's panel leaves looking as it did, over the finished page: it
  // keeps the slab it was on.
  const [workOnSlab, setWorkOnSlab] = useState(runSlab);
  if (workOpen && workOnSlab !== runSlab) setWorkOnSlab(runSlab);
  // The stored diagram's connections are listed under the workspace: Info
  // points there (opening that list) instead of repeating it.
  const seeConnections = useCallback(() => {
    setShowHistory(false);
    const list = document.getElementById(CONNECTIONS_ID);
    if (!(list instanceof HTMLDetailsElement)) return;
    list.open = true;
    list.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
    list.querySelector("summary")?.focus({ preventScroll: true });
  }, []);
  const infoPanel = presented ? (
    <>
      <GenerationActivity
        state={presented.state}
        repository={repository}
        overview={!storedOverviewBelow}
        onSeeConnections={storedOverviewBelow ? seeConnections : undefined}
        generated={presented.lastGenerated}
        facts={
          <InfoFacts
            cost={presented.state.costSummary}
            audit={presented.state.latestSessionAudit}
            sourceFiles={presented.state.sourceFileCount}
          />
        }
      />
    </>
  ) : null;
  const expand = useCallback(() => setExpanded(true), []);
  const collapse = useCallback(() => setExpanded(false), []);
  // The PNG export draws what is on screen: the visible layer's carving.
  // Its painter loads with the first export, not with the page.
  const getDiagram = useCallback(async () => {
    const canvas =
      workspace.current?.querySelector(
        '[data-diagram-visible="true"] [data-diagram-canvas]',
      ) ?? null;
    const { carvedDrawing } = await import("./carved-png");
    return carvedDrawing(canvas);
  }, []);
  useEffect(() => {
    if (active && focusRun.current) {
      stop.current?.focus({ preventScroll: true });
      focusRun.current = false;
    }
    if (
      toolbarVisible &&
      (focusResult.current || work.current?.contains(document.activeElement))
    ) {
      regenerate.current?.focus({ preventScroll: true });
      focusResult.current = false;
    }
  }, [active, toolbarVisible]);
  const regenerateDiagram = () => {
    // Regenerate is a row under More: the run's Stop key takes focus from
    // it, and More gets it back when the run is done.
    focusRun.current =
      document.activeElement === regenerate.current ||
      Boolean(document.activeElement?.closest("[data-regenerate]"));
    setShowHistory(false);
    onRegenerate();
  };
  const cancelGeneration = () => {
    focusResult.current = Boolean(
      presented && document.activeElement === stop.current,
    );
    onCancel();
  };
  return (
    <section
      ref={workspace}
      className={styles.workspace}
      aria-label="Repository diagram"
      data-repository-workspace
      data-ready={ready}
      data-has-diagram={Boolean(presented)}
      // The server-rendered readout under the workspace follows these
      // (readout.module.css): it waits for the stored diagram to be drawn and
      // steps aside once a new run starts on the page.
      data-opening={waiting}
      data-live-run={!showStoredReadout}
    >
      <Glide
        step={`${toolbarVisible} ${workOpen} ${state.status} ${expanded}`}
        within={workspace}
      />
      {/* A run with nothing to carve yet sits on a lit slab. Otherwise the
          name and keys sit on the page, and the diagram, across the page,
          is the slab (.chart; .diagram while a stored one is drawn). */}
      <div
        ref={slab}
        className={cn(runSlab && "e6-slab", styles.slab)}
        data-has-diagram={Boolean(presented)}
        data-run-slab={runSlab}
      >
        <div
          className={styles.toolbarPanel}
          data-open={toolbarVisible}
          aria-hidden={!toolbarVisible}
          inert={!toolbarVisible}
        >
          <RepositoryToolbar
            repository={repository}
            diagram={result.diagram}
            historyId={historyId}
            historyVisible={historyVisible}
            toggleHistory={() => {
              setShowVideo(false);
              setShowHistory((value) => !value);
            }}
            closeHistory={() => setShowHistory(false)}
            infoPanel={infoPanel}
            versions={versions}
            selectedVersion={presented?.number}
            onSelectVersion={selectVersion}
            onRegenerate={regenerateDiagram}
            regenerateDisabled={regenerateDisabled}
            regenerateRef={regenerate}
            getDiagram={getDiagram}
            pending={!presented}
            readme={viewingPrevious ? undefined : readme}
            video={
              video
                ? {
                    id: videoId,
                    open: videoVisible,
                    preload: preloadVideoPlayer,
                    toggle: () => {
                      setShowHistory(false);
                      setShowVideo((value) => !value);
                    },
                  }
                : undefined
            }
          />
        </div>
        {video && (
          <div
            id={videoId}
            role="region"
            aria-label="Explainer video"
            className={styles.fold}
            data-open={videoVisible}
            aria-hidden={!videoVisible}
            inert={!videoVisible}
          >
            {/* Mounted only while open, so closing it stops playback and frees
              audio. A video being made keeps going (features/explainer/runs.ts). */}
            <div className={styles.foldClip}>{videoVisible && video}</div>
          </div>
        )}
        <div
          ref={work}
          className={styles.workPanel}
          data-open={workOpen}
          data-on-slab={workOnSlab}
          aria-hidden={!workVisible}
          inert={!workVisible}
        >
          {workOnSlab && !workOpen && (
            <div className={cn("e6-slab", styles.leavingSlab)} />
          )}
          {(hasGeneration || workOpen) && (
            <div className={styles.work} data-failed={failed}>
              {hasGeneration && (
                <>
                  {(!toolbarVisible || ready) && (
                    <RepositorySource
                      repository={repository}
                      // Leaving, it still shows the run's own Stop.
                      active={active || ready}
                      stopRef={stop}
                      onCancel={cancelGeneration}
                      onRetry={engineFailed ? drawAgain : regenerateDiagram}
                      editable={state.errorCode === "REPOSITORY_NOT_FOUND"}
                    />
                  )}
                  <GenerationFeedback
                    key={state.startedAt ?? "stored"}
                    state={state}
                    active={active}
                    renderFailed={renderFailed}
                    engineFailed={engineFailed}
                    hasPrevious={!workOnSlab}
                    recovery={recovery}
                  />
                </>
              )}
            </div>
          )}
        </div>
        <span className="sr-only" role="status">
          {ready && versions.length > 1
            ? `Viewing diagram version ${presented?.number}`
            : announcement}
        </span>
        <div
          className={cn(styles.diagram, waiting && !beforeRun && "e6-slab")}
          // The first diagram has not been seen anywhere else: it appears in
          // its place. Full screen it is fixed to the window, which a moving
          // parent would undo.
          data-glide={(presented && !expanded) || undefined}
          data-fullscreen={expanded}
          data-opening={waiting && !beforeRun}
          aria-busy={(active || waiting) && !presented}
        >
          {posterShown && firstDrawing && (
            <DiagramPoster ref={poster} drawing={firstDrawing} />
          )}
          {layers.map((layer) => {
            const visible = presented?.key === layer.key;
            const candidate = candidateKey === layer.key;
            return (
              <div
                key={layer.key}
                className={styles.graphLayer}
                data-diagram-visible={visible}
                // Taking the server's drawing's place: at once, no fade.
                data-instant={
                  versions.length > 1 ||
                  (drawnByServer && !hasGeneration) ||
                  undefined
                }
                aria-hidden={!visible}
                inert={!visible}
              >
                <MermaidChart
                  chart={layer.diagram}
                  keepLayout={
                    publicDiagram !== null && layer.diagram === publicDiagram
                  }
                  storedLayout={
                    publicDiagram !== null && layer.diagram === publicDiagram
                      ? publicLayout
                      : null
                  }
                  firstDrawing={
                    publicDiagram !== null && layer.diagram === publicDiagram
                      ? firstDrawing
                      : null
                  }
                  drawnAlready={drawnByServer}
                  zoomingEnabled={finePointer}
                  expanded={expanded && visible}
                  onExpand={expand}
                  onCollapse={collapse}
                  title={repository}
                  containerClassName={styles.chart}
                  lampRef={slab}
                  onRenderComplete={candidate ? complete : undefined}
                  onRenderError={candidate ? fail : undefined}
                />
              </div>
            );
          })}
        </div>
        {failed && state.latestSessionAudit && (
          <details className={styles.diagnostics}>
            <summary>
              Technical details <ChevronDown size={13} aria-hidden="true" />
            </summary>
            <Suspense fallback={null}>
              <GenerationAuditPanel audit={state.latestSessionAudit} />
            </Suspense>
          </details>
        )}
        {(ready || posterShown) && (
          <SponsorSlot surface="diagram" className={styles.sponsor} />
        )}
      </div>
      {/* Ways to open a wide diagram, on trial (preview hosts, ?view=). */}
    </section>
  );
}
