import type { DiagramReadout } from "~/features/diagram/readout";
import { isGoogleRepository, isGoogleRepositoryName } from "./google-index";
import names from "./reviewed-diagrams.json";

// Public projects checked on GitHub and against their stored diagrams on
// Dec 25. Keep the full owner/name: a fork with the same name isn't reviewed.
// Only the diagram page qualifies, not a video or a Markdown copy.
export const REVIEWED_DIAGRAMS: ReadonlySet<string> = new Set(names);
export const REVIEWED_SINCE = new Date("2026-12-25T14:41:00Z");

export function isReviewedDiagram(owner: string, repo: string) {
  return (
    isGoogleRepositoryName(repo) &&
    REVIEWED_DIAGRAMS.has(`${owner}/${repo}`.toLowerCase())
  );
}

export function isGoogleDiagram(
  owner: string,
  repo: string,
  stars: number | null | undefined,
  readout: DiagramReadout | null,
): boolean {
  if (!readout?.componentCount) return false;
  if (isGoogleRepository(repo, stars)) return true;
  // A re-draw can replace a good diagram with a sparse one. Check the
  // rendered facts again, including distinct paths into the source.
  return (
    isReviewedDiagram(owner, repo) &&
    readout.componentCount >= 5 &&
    readout.connections.length >= 4 &&
    readout.entryPoints.length >= 2 &&
    readout.explanation.trim().length >= 200
  );
}
