import type { DiagramStreamState } from "~/features/diagram/types";
import { githubAccessTitle } from "~/features/diagram/github-access";
import { GITHUB_CONNECT_ENABLED } from "~/features/credentials/github-connect";
import { generationStep } from "./progress";

function generationTitle(state: DiagramStreamState) {
  if (state.status === "idle") return "Opening your diagram";
  if (state.status === "started")
    return state.lastActivityAt
      ? "Reading the repository"
      : "Connecting to your repository";
  if (generationStep(state.status) === 1)
    return "Understanding the architecture";
  if (state.status === "graph_retry") return "Refining the connections";
  if (state.status === "diagram_compiling" || state.status === "complete")
    return "Drawing your diagram";
  return "Mapping the connections";
}

/**
 * What the purple pour along the repository's well shows: "wait" while
 * the run waits on the model (from the press of Regenerate to its first
 * words, and between stages), "stream" while the overview is being
 * written (the words are the motion; the pour slows), "rest" when the
 * server has gone quiet, "off" when nothing runs.
 */
export function pourPhase(
  state: DiagramStreamState,
  active: boolean,
  failed: boolean,
  quiet: boolean,
): "wait" | "stream" | "rest" | "off" {
  if (failed || !active) return "off";
  if (quiet) return "rest";
  return state.status === "explanation_chunk" ? "stream" : "wait";
}

export function feedbackState(
  state: DiagramStreamState,
  active: boolean,
  renderFailed: boolean,
  seconds: number,
  now: number,
) {
  const failed = state.status === "error" || renderFailed;
  const cancelled = state.errorCode === "GENERATION_CANCELLED";
  const rendering =
    state.status === "diagram_compiling" || state.status === "complete";
  const quiet =
    active &&
    !rendering &&
    (state.lastActivityAt !== undefined
      ? now - state.lastActivityAt > 25_000
      : seconds > 25);
  if (failed)
    return {
      failed,
      cancelled,
      quiet,
      title: cancelled
        ? "Generation stopped"
        : renderFailed
          ? "Couldn’t display the diagram"
          : state.errorCode === "CONNECTION_LOST"
            ? "Connection lost"
            : (githubAccessTitle(state.errorCode) ??
              "Couldn’t generate the diagram"),
      description: cancelled
        ? ""
        : GITHUB_CONNECT_ENABLED && state.errorCode === "REPOSITORY_NOT_FOUND"
          ? "Check the URL above. If it’s right, connect GitHub and select this repository."
          : GITHUB_CONNECT_ENABLED && state.errorCode === "GITHUB_AUTH_REQUIRED"
            ? "Connect GitHub and select this repository to generate your diagram."
            : state.error,
    };
  return {
    failed,
    cancelled,
    quiet,
    title: quiet ? "Waiting for an update" : generationTitle(state),
    description: quiet
      ? "No recent updates from the server."
      : state.notice && !rendering
        ? state.notice
        : seconds >= 20 && state.lastActivityAt && !rendering
          ? "Still working · receiving updates"
          : "",
  };
}
