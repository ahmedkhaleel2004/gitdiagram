"use client";

import { GitHubIcon } from "~/components/icons/github-icon";
import {
  githubConnectUrl,
  type GitHubConnectSource,
} from "~/features/credentials/github-connect";
import { captureAnalyticsEvent } from "~/lib/analytics-client";

export function GitHubConnectLink({
  repository,
  source = "repo",
  returnTo,
  install = false,
  inDialog = false,
  className,
}: {
  repository?: string;
  source?: GitHubConnectSource;
  returnTo?: string;
  install?: boolean;
  inDialog?: boolean;
  className: string;
}) {
  return (
    <a
      href={githubConnectUrl({ repository, source, returnTo, install })}
      data-dialog-autofocus={inDialog || undefined}
      onClick={() =>
        captureAnalyticsEvent("github_connect_started", {
          source,
          mode: install ? "install" : "authorize",
          ...(!inDialog && { entrypoint: "recovery" }),
        })
      }
      className={className}
    >
      <GitHubIcon aria-hidden="true" width={17} height={17} />
      {install ? "Choose repositories on GitHub" : "Continue with GitHub"}
    </a>
  );
}
