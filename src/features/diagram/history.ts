import type { GenerationCostSummary } from "~/features/diagram/cost";
import type {
  DiagramGraph,
  GenerationSessionAudit,
} from "~/features/diagram/graph";

export interface DiagramVersion {
  id: string;
  diagram: string;
  explanation?: string;
  graph?: DiagramGraph;
  latestSessionAudit?: GenerationSessionAudit;
  costSummary?: GenerationCostSummary;
  createdAt: string;
  source: "stored" | "generated";
}

export const MAX_DIAGRAM_HISTORY = 5;

function historyStorageKey(repository: string): string {
  return `gitdiagram:diagram-history:${repository.toLowerCase()}`;
}

function isValidVersion(entry: unknown): entry is DiagramVersion {
  if (!entry || typeof entry !== "object") return false;
  const candidate = entry as Partial<DiagramVersion>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.diagram === "string" &&
    candidate.diagram.trim().length > 0 &&
    typeof candidate.createdAt === "string" &&
    (candidate.source === "stored" || candidate.source === "generated")
  );
}

export function readDiagramHistory(repository: string): DiagramVersion[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(historyStorageKey(repository));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidVersion).slice(0, MAX_DIAGRAM_HISTORY);
  } catch {
    return [];
  }
}

export function writeDiagramHistory(
  repository: string,
  versions: DiagramVersion[],
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      historyStorageKey(repository),
      JSON.stringify(versions.slice(0, MAX_DIAGRAM_HISTORY)),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions; in-memory state still works.
  }
}

export function pushDiagramVersion(
  existing: DiagramVersion[],
  incoming: Omit<DiagramVersion, "id"> & { id?: string },
): { versions: DiagramVersion[]; activeId: string } {
  const trimmed = incoming.diagram.trim();
  if (!trimmed) {
    return {
      versions: existing,
      activeId: existing[0]?.id ?? "",
    };
  }

  const duplicate = existing.find((item) => item.diagram.trim() === trimmed);
  if (duplicate) {
    return {
      versions: existing,
      activeId: duplicate.id,
    };
  }

  const id =
    incoming.id ??
    (typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const entry: DiagramVersion = {
    id,
    diagram: incoming.diagram,
    explanation: incoming.explanation,
    graph: incoming.graph,
    latestSessionAudit: incoming.latestSessionAudit,
    costSummary: incoming.costSummary,
    createdAt: incoming.createdAt,
    source: incoming.source,
  };

  const next = [entry, ...existing].slice(0, MAX_DIAGRAM_HISTORY);
  return { versions: next, activeId: entry.id };
}
