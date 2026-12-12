"use client";

import { useEffect, useState, type ReactNode } from "react";
import { PlayerSkeleton } from "~/components/explainer/player-skeleton";
import { ExternalLink, Key, LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import type { DiagramStateResponse } from "~/features/diagram/types";
import type { FirstDrawing } from "~/features/diagram/first-drawing";
import { RepositoryWorkspace } from "~/components/generation/repository-workspace";
import { loadDiagramRenderer } from "~/components/generation/load-diagram-renderer";
import { useDiagram } from "~/hooks/useDiagram";
import { useGitHubConnectResult } from "~/hooks/use-github-connect-result";
import { useStarReminder } from "~/hooks/useStarReminder";
import { usePublicDiagram } from "~/hooks/use-public-diagram";
import { Toaster } from "~/components/ui/sonner";
import { TooltipProvider } from "~/components/ui/tooltip";
import { isExampleRepo } from "~/lib/exampleRepos";
import { repositoryName } from "~/lib/repository-name";
import { VIDEOS_ENABLED } from "~/lib/video-flag";
import { githubAccessTitle } from "~/features/diagram/github-access";
import controls from "~/components/generation/workspace.module.css";
import { readyLazy } from "~/components/ready-lazy";

const ExplainerVideo = readyLazy(
  () =>
    import("~/components/explainer/explainer-video").then(
      (module) => module.ExplainerVideo,
    ),
  "ExplainerVideo",
  (failed) => <PlayerSkeleton failed={failed} />,
);

const loadApiKeyDialog = () =>
  import("~/components/api-key-dialog").then((module) => module.ApiKeyDialog);
// Loaded when first wanted; stays mounted after so it can animate closed.
const ApiKeyDialog = readyLazy(loadApiKeyDialog, "ApiKeyDialog");

const PrivateReposDialog = readyLazy(
  () =>
    import("~/components/private-repos-dialog").then(
      (module) => module.PrivateReposDialog,
    ),
  "PrivateReposDialog",
);

type RepoPageClientProps = {
  username: string;
  repo: string;
  initialState?: DiagramStateResponse | null;
  initialStateIsAuthoritative?: boolean;
  /** Server-rendered text of the stored diagram, shown under the workspace. */
  readout?: ReactNode;
  /**
   * Where the stored diagram's layout is kept, laid out ahead of time
   * (src/features/diagram/stored-layout.ts). The page preloads it.
   */
  storedLayout?: string | null;
  /**
   * The stored diagram's first drawing (first-drawing.ts): drawn into the
   * page by the server, and the viewer's to take over without fetching.
   */
  firstDrawing?: FirstDrawing | null;
};

export default function RepoPageClient({
  username,
  repo,
  initialState = null,
  initialStateIsAuthoritative = false,
  readout,
  storedLayout = null,
  firstDrawing = null,
}: RepoPageClientProps) {
  const [showGithubAccess, setShowGithubAccess] = useState(false);
  const [connectResult, dismissConnectResult] = useGitHubConnectResult("repo");
  useStarReminder();
  const normalizedUsername = username.toLowerCase();
  const normalizedRepo = repo.toLowerCase();
  const repository = `${normalizedUsername}/${normalizedRepo}`;
  // What the page shows: spelled as GitHub does when the stored diagram knows.
  const shownName = repositoryName(
    normalizedUsername,
    normalizedRepo,
    initialState?.githubName,
  );
  const {
    diagram,
    error,
    loading,
    lastGenerated,
    showApiKeyDialog,
    handleApiKeySaved,
    handleCloseApiKeyDialog,
    handleOpenApiKeyDialog,
    handleRegenerate,
    handleCancel,
    handleDiagramRenderError,
    state,
  } = useDiagram(
    normalizedUsername,
    normalizedRepo,
    initialState,
    initialStateIsAuthoritative,
  );
  const [apiKeyDialogWanted, setApiKeyDialogWanted] = useState(false);
  if (showApiKeyDialog && !apiKeyDialogWanted) setApiKeyDialogWanted(true);
  const hasDiagram = Boolean(diagram);
  const publicDiagram = usePublicDiagram({
    owner: normalizedUsername,
    repo: normalizedRepo,
    ready: hasDiagram && state.status === "complete",
    knownPublicAt: initialStateIsAuthoritative
      ? initialState?.lastSuccessfulAt
      : null,
  });
  const showApiKeyCta =
    state.errorCode === "RATE_LIMITED" ||
    Boolean(error?.includes("API key")) ||
    Boolean(state.error?.includes("API key"));
  const showGithubAccessCta = Boolean(githubAccessTitle(state.errorCode));

  // The stored layout fits only the stored diagram.
  const publicLayout = initialStateIsAuthoritative ? storedLayout : null;
  const publicDrawing = initialStateIsAuthoritative ? firstDrawing : null;
  useEffect(() => {
    if (hasDiagram || loading)
      void loadDiagramRenderer(publicLayout, Boolean(publicDrawing));
  }, [hasDiagram, loading, publicDrawing, publicLayout]);
  // Back from "Continue with GitHub": the page load already retries the
  // diagram with the new sign-in; a sign-in that did not finish reopens the
  // dialog with the reason.
  useEffect(() => {
    if (connectResult?.status === "connected") {
      toast.success("GitHub connected");
    } else if (connectResult?.status === "failed") {
      setShowGithubAccess(true);
    }
  }, [connectResult]);
  useEffect(() => {
    if (!state.persistenceWarning) return;
    toast.warning("Diagram generated, but not saved", {
      description: state.persistenceWarning,
      duration: 8_000,
    });
  }, [state.persistenceWarning]);

  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={300}>
      <main>
        <RepositoryWorkspace
          repository={`${shownName.owner}/${shownName.repo}`}
          state={state}
          loading={loading}
          lastGenerated={lastGenerated}
          onRegenerate={() => void handleRegenerate()}
          onCancel={handleCancel}
          onRenderError={handleDiagramRenderError}
          regenerateDisabled={isExampleRepo(normalizedUsername, normalizedRepo)}
          readme={publicDiagram ?? undefined}
          overviewBelow={Boolean(readout)}
          publicDiagram={
            initialStateIsAuthoritative ? (initialState?.diagram ?? null) : null
          }
          publicLayout={publicLayout}
          firstDrawing={publicDrawing}
          preloadVideoPlayer={ExplainerVideo.preload}
          video={
            VIDEOS_ENABLED ? (
              <ExplainerVideo
                username={normalizedUsername}
                repo={normalizedRepo}
              />
            ) : undefined
          }
          recovery={
            <>
              {showGithubAccessCta && (
                <button
                  type="button"
                  onClick={() => setShowGithubAccess(true)}
                  className={`${controls.actionButton} ${controls.primary}`}
                >
                  <LockKeyhole size={14} aria-hidden="true" />
                  Add GitHub access
                </button>
              )}
              {showApiKeyCta && (
                <button
                  type="button"
                  onClick={handleOpenApiKeyDialog}
                  onFocus={() => void ApiKeyDialog.preload()}
                  onPointerEnter={() => void ApiKeyDialog.preload()}
                  className={`${controls.actionButton} ${controls.primary}`}
                >
                  <Key size={14} aria-hidden="true" />
                  Use Your AI Key
                </button>
              )}
              <a
                href={`https://github.com/${repository}`}
                target="_blank"
                rel="noopener noreferrer"
                className={controls.actionButton}
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                Open repository on GitHub
              </a>
            </>
          }
        />
        {readout}
        {apiKeyDialogWanted && (
          <ApiKeyDialog
            isOpen={showApiKeyDialog}
            onClose={handleCloseApiKeyDialog}
            onSaved={handleApiKeySaved}
          />
        )}
        {showGithubAccess && (
          <PrivateReposDialog
            isOpen
            repository={repository}
            connectError={
              connectResult?.status === "failed"
                ? connectResult.reason
                : undefined
            }
            onClose={() => {
              setShowGithubAccess(false);
              dismissConnectResult();
            }}
            onSaved={() => void handleRegenerate()}
          />
        )}
        <Toaster />
      </main>
    </TooltipProvider>
  );
}
