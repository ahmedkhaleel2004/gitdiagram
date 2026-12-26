"use client";

import Link from "next/link";

import { GitHubConnectLink } from "./github-connect-link";
import {
  GITHUB_CONNECT_ENABLED,
  GITHUB_CONNECT_FAILURES,
  githubConnectUrl,
  type GitHubConnectFailure,
  type GitHubConnectSource,
} from "~/features/credentials/github-connect";
import { captureAnalyticsEvent } from "~/lib/analytics-client";

import {
  CredentialDialog,
  type CredentialDialogPrimaryContext,
} from "./credential-dialog";
import styles from "./credential-dialog.module.css";

interface PrivateReposDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
  repository?: string;
  /** Where "Continue with GitHub" was opened from, to come back to it. */
  source?: GitHubConnectSource;
  /** The page to come back to, for the header's dialog. */
  returnTo?: string;
  /** Why the last GitHub sign-in did not finish, if it did not. */
  connectError?: GitHubConnectFailure;
}

function GitHubConnect({
  context: { status, disconnectGitHub, isPending, pendingAction },
  repository,
  source,
  returnTo,
  connectError,
}: {
  context: CredentialDialogPrimaryContext;
  repository?: string;
  source: GitHubConnectSource;
  returnTo?: string;
  connectError?: GitHubConnectFailure;
}) {
  const needsInstall =
    connectError === "no_access" &&
    Boolean(repository) &&
    status?.githubAppConnected !== false;
  const showError =
    connectError && (connectError !== "no_access" || needsInstall);

  return (
    <div className={styles.stack}>
      {showError && (
        <p role="alert" className={needsInstall ? styles.note : styles.alert}>
          {needsInstall ? (
            <>
              GitDiagram can’t see this repository yet. Select{" "}
              <strong className="ph-no-capture wrap-anywhere">
                {repository}
              </strong>{" "}
              on GitHub. Your organization may need to approve access.
            </>
          ) : (
            GITHUB_CONNECT_FAILURES[connectError]
          )}
        </p>
      )}
      <GitHubConnectLink
        repository={repository}
        source={source}
        returnTo={returnTo}
        install={needsInstall}
        inDialog
        className={`e6-key ${styles.key} ${styles.wide}`}
      />
      <p className={styles.note}>
        {needsInstall
          ? "Read-only access."
          : "Read-only, for just the repositories you pick."}{" "}
        {needsInstall && (
          <a
            href={githubConnectUrl({ repository, source, returnTo })}
            onClick={() =>
              captureAnalyticsEvent("github_connect_started", {
                source,
                mode: "authorize",
              })
            }
            className={styles.textButton}
          >
            Sign in again
          </a>
        )}
      </p>
      {status?.githubAppConnected && (
        <p className={`${styles.note} ${styles.connected}`}>
          <span className="e6-led" data-on="true" aria-hidden="true" />
          <span>
            Connected as{" "}
            <strong className="break-all">@{status.githubLogin}</strong>.
          </span>{" "}
          <button
            type="button"
            onClick={() => void disconnectGitHub()}
            disabled={isPending}
            className={`${styles.textButton} ${styles.inline}`}
          >
            {pendingAction === "disconnect" ? "Disconnecting..." : "Disconnect"}
          </button>
        </p>
      )}
    </div>
  );
}

export function PrivateReposDialog({
  repository,
  source = "repo",
  returnTo,
  connectError,
  ...props
}: PrivateReposDialogProps) {
  const tokenUrl = new URL(
    "https://github.com/settings/personal-access-tokens/new",
  );
  tokenUrl.search = new URLSearchParams({
    name: "GitDiagram",
    description: "Read selected repositories to generate architecture diagrams",
    expires_in: "30",
    contents: "read",
    ...(repository ? { target_name: repository.split("/")[0]! } : {}),
  }).toString();
  const aiPrompt = [
    `Help me connect ${repository ? `https://github.com/${repository}` : "a private GitHub repository"} to GitDiagram.`,
    `Use my browser to open ${tokenUrl.toString()} and create a fine-grained personal access token named GitDiagram that expires in 30 days.`,
    repository
      ? `Choose the resource owner ${repository.split("/")[0]} and grant access only to the ${repository} repository.`
      : "Ask me which repository I want to use, then choose its resource owner and grant access only to that repository.",
    "Set repository Contents to Read-only; Metadata read access is included automatically. Do not add write or account permissions.",
    "If the organization requires approval, tell me what its admin needs to approve.",
    "Help me paste the token directly into GitDiagram's Private repositories dialog and save it. Do not put the token in chat, logs, or files.",
    "If you cannot use my browser, walk me through these steps briefly.",
  ].join("\n\n");

  return (
    <CredentialDialog
      {...props}
      credential="github_pat"
      title={
        connectError === "no_access" && repository
          ? "Allow repository access"
          : "Private repositories"
      }
      description={
        GITHUB_CONNECT_ENABLED && connectError === "no_access" && repository
          ? "You choose which repositories GitDiagram can read."
          : GITHUB_CONNECT_ENABLED
            ? "Connect GitHub to let GitDiagram read your private repositories."
            : "Use a token to let GitDiagram read your private repositories."
      }
      primary={
        GITHUB_CONNECT_ENABLED
          ? (context) => (
              <GitHubConnect
                context={context}
                repository={repository}
                source={source}
                returnTo={returnTo}
                connectError={connectError}
              />
            )
          : undefined
      }
      alternativeLabel="Use a personal access token instead"
      setup={{
        instructions: (
          <>
            On GitHub, choose the repository owner and select{" "}
            {repository ? (
              <strong className="break-all">{repository}</strong>
            ) : (
              <span>your repository</span>
            )}
            ; <strong>Contents: Read-only</strong> is already set.
          </>
        ),
        url: tokenUrl.toString(),
        linkLabel: "Create token on GitHub",
        aiPrompt,
      }}
      dataUsage={
        <>
          {GITHUB_CONNECT_ENABLED && (
            <>
              Continue with GitHub gives GitDiagram read-only access to only the
              repositories you pick, and you can remove it anytime in your
              GitHub settings. We keep your public GitHub profile and may email
              you about GitDiagram; you can ask us to delete it anytime (
              <Link href="/privacy#continue-with-github">privacy</Link>).{" "}
            </>
          )}
          Your {GITHUB_CONNECT_ENABLED ? "sign-in or token" : "token"} is kept
          in a protected browser cookie for 30 days. Repository content is sent
          to the AI provider to generate your diagram. Private diagrams are
          stored privately on GitDiagram.
        </>
      }
    />
  );
}
