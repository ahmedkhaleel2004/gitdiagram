import type { DiagramStreamState } from "~/features/diagram/types";

export interface PresentedDiagram {
  key: string;
  diagram: string;
  state: DiagramStreamState;
  lastGenerated?: Date;
}

export function diagramPresentation(
  state: DiagramStreamState,
  loading: boolean,
  presented?: PresentedDiagram,
  failedKey?: string,
) {
  const candidateKey = state.diagram
    ? `${state.startedAt ?? "stored"}:${state.diagram}`
    : undefined;
  const canRender = Boolean(
    candidateKey &&
    // Compiled is final: it is drawn and shown while the server saves it.
    (state.status === "complete" ||
      state.status === "diagram_compiling" ||
      (state.status === "error" && !presented)) &&
    candidateKey !== failedKey,
  );
  const pending = canRender && candidateKey !== presented?.key;
  const renderFailed = Boolean(candidateKey && failedKey === candidateKey);
  const failed = state.status === "error" || renderFailed;
  // Restoring saved Mermaid is a render, not a new generation. Keep the result
  // header in place without briefly replaying its completed activity.
  const restoring = Boolean(
    pending && state.startedAt === undefined && !failed,
  );
  // The finished diagram is on screen. Only the server's own bookkeeping is
  // left of the run (saving, counting tokens): nobody waits for that.
  const saving = Boolean(
    state.status === "diagram_compiling" &&
    candidateKey &&
    candidateKey === presented?.key,
  );
  const busy = loading && !saving;
  const ready = Boolean(presented && !pending && !busy && !failed);
  const active = !failed && !restoring && (busy || pending);
  const toolbarVisible = Boolean((presented || restoring) && !active);
  const hasGeneration = state.startedAt !== undefined || failed;
  const workVisible = hasGeneration && !ready;
  const opening = !presented && !hasGeneration;
  const announcement = ready
    ? "Diagram ready"
    : opening
      ? "Loading diagram"
      : "";
  const layers: Array<{ key: string; diagram: string }> = [];
  if (presented) layers.push(presented);
  if (pending && candidateKey && state.diagram)
    layers.push({ key: candidateKey, diagram: state.diagram });
  return {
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
  };
}
