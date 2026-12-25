"use client";

import { useState } from "react";
import type { DiagramStreamState } from "~/features/diagram/types";

import { ENGINE_FAILED } from "~/features/diagram/elk-start";
import {
  diagramPresentation,
  type PresentedDiagram,
} from "./diagram-presentation";

// Keep a bounded number of already drawn diagrams so switching is instant.
const MAX_VERSIONS = 3;
export type DiagramVersion = PresentedDiagram & { number: number };
interface Versions {
  entries: DiagramVersion[];
  selected?: number;
}

// Keep the last successfully rendered result across a new stream, cancellation,
// or render failure. A new run must report its own render even for identical text.
export function useDiagramPresentation(
  state: DiagramStreamState,
  loading: boolean,
  lastGenerated: Date | undefined,
  onRenderError: (message: string) => void,
  onDrawAgain: () => void,
) {
  // Only this workspace holds the history, including for private repos.
  const [versions, setVersions] = useState<Versions>({ entries: [] });
  const { entries, selected } = versions;
  const latest = entries[0];
  const presented =
    entries.find((entry) => entry.number === selected) ?? latest;
  const selectVersion = (number: number) => {
    setVersions((current) => ({ ...current, selected: number }));
  };
  const [failedKey, setFailedKey] = useState<string>();
  const presentation = diagramPresentation(state, loading, latest, failedKey);
  const { candidateKey } = presentation;
  const present = () => {
    if (!candidateKey || !state.diagram || candidateKey === failedKey) return;
    const next = {
      key: candidateKey,
      diagram: state.diagram,
      state,
      lastGenerated,
    };
    setVersions((current) => {
      const last = current.entries[0];
      if (last?.key === candidateKey) return current;
      if (
        !last ||
        (state.status !== "complete" && state.status !== "diagram_compiling") ||
        state.startedAt === undefined
      )
        return { entries: [{ ...next, number: 1 }] };

      // Identical output refreshes that version's metadata. Never evict the
      // version the user regenerated from when making room for a new one.
      const same = last.diagram === next.diagram;
      const older = current.entries.filter(
        (entry) => entry.diagram !== next.diagram,
      );
      if (older.length >= MAX_VERSIONS) {
        const oldest = older.length - 1;
        older.splice(
          older[oldest]?.number === current.selected ? oldest - 1 : oldest,
          1,
        );
      }
      return {
        entries: [
          { ...next, number: same ? last.number : last.number + 1 },
          ...older,
        ],
      };
    });
  };
  // Shown while its run was being saved: Info gets what the end of the run
  // brought (its cost, when it was made).
  if (
    state.status === "complete" &&
    latest?.key === candidateKey &&
    latest?.state.status === "diagram_compiling"
  )
    setVersions((current) => ({
      ...current,
      entries: current.entries.map((entry) =>
        entry.key === candidateKey ? { ...entry, state, lastGenerated } : entry,
      ),
    }));
  // The diagram is here but the code that lays it out is not: it can be
  // drawn again without a new run. Kept here, as the end of the run
  // clears the state's own error.
  const [engineFailed, setEngineFailed] = useState(false);
  const fail = (message: string) => {
    setEngineFailed(message.includes(ENGINE_FAILED));
    setFailedKey(candidateKey);
    onRenderError(message);
  };
  const result = presented ?? {
    diagram: state.diagram ?? "",
    state,
    lastGenerated,
  };
  // Comparing never changes the candidate or starts another render.
  return {
    presented,
    result,
    ...presentation,
    layers: [...presentation.layers, ...entries.slice(1)],
    complete: present,
    fail,
    engineFailed: engineFailed && presentation.renderFailed,
    drawAgain: () => {
      setFailedKey(undefined);
      onDrawAgain();
    },
    versions: entries,
    viewingPrevious: presented !== latest,
    selectVersion,
  };
}
