import type { GenerationSessionAudit } from "~/features/diagram/graph";

export type ArtifactVisibility = "public" | "private";

export interface DiagramArtifact {
  version: 1;
  visibility: ArtifactVisibility;
  username: string;
  repo: string;
  stargazerCount: number | null;
  /**
   * "owner/Repo" as GitHub spells it, for titles and headings (the keys and
   * the fields above are lowercase). Missing from diagrams made before it
   * was kept that the back-fill did not reach.
   */
  githubName?: string;
  diagram: string;
  explanation: string;
  graph: GenerationSessionAudit["graph"];
  generatedAt: string;
  usedOwnKey: boolean;
  latestSessionSummary: GenerationSessionAudit;
  lastSuccessfulAt: string;
}

export interface PublicDiagramPreview {
  version: 1;
  username: string;
  repo: string;
  diagram: string;
  lastSuccessfulAt: string;
}

export interface StoredFailureSummary {
  version: 1;
  visibility: ArtifactVisibility;
  username: string;
  repo: string;
  latestSessionSummary: GenerationSessionAudit;
}
