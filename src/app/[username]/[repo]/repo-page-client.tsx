"use client";

import { useEffect, useState, type ReactNode } from "react";
import { PlayerSkeleton } from "~/components/explainer/player-skeleton";
import { ExternalLink, Key, LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import type { DiagramStateResponse } from "~/features/diagram/types";
import type { FirstDrawing } from "~/features/diagram/first-drawing";
import { RepositoryWorkspace } from "~/components/generation/repository-workspace";
import {
  loadDiagramRenderer,
  warmDiagramEngine,
} from "~/components/generation/load-diagram-renderer";
import { useDiagram } from "~/hooks/useDiagram";
import { useGitHubConnectResult } from "~/hooks/use-github-connect-result";
import { useStarReminder } from "~/hooks/useStarReminder";
import { usePublicDiagram } from "~/hooks/use-public-diagram";
import { Toaster } from "~/components/ui/sonner";
import { TooltipProvider } from "~/components/ui/tooltip";
import { isExampleRepo } from "~/lib/exampleRepos";
import { repositoryName } from "~/lib/repository-name";
import { VIDEOS_ENABLED } from "~/lib/video-flag";
import { GitHubConnectLink } from "~/components/github-connect-link";
import { getCredentialStatus } from "~/features/credentials/api";
import { GITHUB_CONNECT_ENABLED } from "~/features/credentials/github-connect";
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
    handleAccessSaved,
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
    knownPublicAt: state.publicCopyAt,
  });
  const showApiKeyCta =
    state.errorCode === "RATE_LIMITED" ||
    Boolean(error?.includes("API key")) ||
    Boolean(state.error?.includes("API key"));
  const showGithubAccessCta = Boolean(githubAccessTitle(state.errorCode));

  const missingAccess =
    connectResult?.status === "failed" && connectResult.reason === "no_access";
  const directConnect =
    GITHUB_CONNECT_ENABLED &&
    (state.errorCode === "REPOSITORY_NOT_FOUND" ||
      state.errorCode === "GITHUB_AUTH_REQUIRED" ||
      (missingAccess && showGithubAccessCta));
  // GitHub also returns "not found" when an existing installation does
  // not include this repo. Offer to extend it without another sign-in.
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!directConnect || showGithubAccess) return;
    let current = true;
    void getCredentialStatus()
      .then((status) => {
        if (current) setConnected(Boolean(status.githubAppConnected));
      })
      .catch(() => {
        // Ordinary authorization still works if the status check fails.
      });
    return () => {
      current = false;
    };
  }, [directConnect, showGithubAccess]);
  const needsInstall = missingAccess || connected;

  // The stored layout fits only the stored diagram.
  const publicLayout = initialStateIsAuthoritative ? storedLayout : null;
  const publicDrawing = initialStateIsAuthoritative ? firstDrawing : null;
  useEffect(() => {
    if (hasDiagram || loading)
      void loadDiagramRenderer(publicLayout, Boolean(publicDrawing));
  }, [hasDiagram, loading, publicDrawing, publicLayout]);
  // A run has started (not just the look for a stored diagram) and its
  // diagram is not here yet.
  const writing = loading && state.startedAt !== undefined && !hasDiagram;
  useEffect(() => {
    if (writing) return warmDiagramEngine();
  }, [writing]);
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
              {directConnect ? (
                <div className={controls.accessActions}>
                  <GitHubConnectLink
                    repository={repository}
                    install={needsInstall}
                    className={`${controls.actionButton} ${controls.primary}`}
                  />
                  <div className={controls.accessLinks}>
                    <button
                      type="button"
                      onClick={() => setShowGithubAccess(true)}
                    >
                      Access options
                    </button>
                    <a
                      href={`https://github.com/${repository}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      View on GitHub{" "}
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  </div>
                  <p className={controls.accessNote}>
                    Read-only access to repos you choose. We save your public
                    profile and may email you. The AI provider receives repo
                    content.{" "}
                    <a
                      href="/privacy#continue-with-github"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Privacy
                    </a>
                  </p>
                </div>
              ) : (
                showGithubAccessCta && (
                  <button
                    type="button"
                    onClick={() => setShowGithubAccess(true)}
                    className={`${controls.actionButton} ${controls.primary}`}
                  >
                    <LockKeyhole size={14} aria-hidden="true" />
                    Add GitHub access
                  </button>
                )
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
              {!directConnect && (
                <a
                  href={`https://github.com/${repository}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={controls.actionButton}
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  Open repository on GitHub
                </a>
              )}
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
                : directConnect && connected
                  ? "no_access"
                  : undefined
            }
            onClose={() => {
              setShowGithubAccess(false);
              if (missingAccess) setConnected(true);
              dismissConnectResult();
            }}
            onSaved={handleAccessSaved}
          />
        )}
        <Toaster />
      </main>
    </TooltipProvider>
  );
}
