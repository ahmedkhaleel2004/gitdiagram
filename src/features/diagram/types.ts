import type { GenerationRun } from "~/features/diagram/connection";
import type { GenerationCostSummary } from "~/features/diagram/cost";
import type {
  DiagramGraph,
  GenerationSessionAudit,
  GraphAttemptAudit,
} from "~/features/diagram/graph";

export type DiagramStreamStatus =
  | "idle"
  | "started"
  | "explanation_sent"
  | "explanation"
  | "explanation_chunk"
  | "graph_sent"
  | "graph"
  | "graph_retry"
  | "graph_validating"
  | "diagram_compiling"
  | "complete"
  | "error";

export interface DiagramStreamState {
  status: DiagramStreamStatus;
  startedAt?: number;
  lastActivityAt?: number;
  sourceFileCount?: number;
  sessionId?: string;
  message?: string;
  /** Shown to the visitor for the rest of the run: a backup model took over. */
  notice?: string;
  costSummary?: GenerationCostSummary;
  quotaResetAt?: string;
  explanation?: string;
  diagram?: string;
  graph?: DiagramGraph;
  graphAttempts?: GraphAttemptAudit[];
  error?: string;
  errorCode?: string;
  validationError?: string;
  failureStage?: string;
  latestSessionAudit?: GenerationSessionAudit;
  persistenceWarning?: string;
  /**
   * When the public copy of `diagram` was stored (public-copy.ts). Absent for
   * a private or unsaved diagram, and while a run has not finished.
   */
  publicCopyAt?: string;
  /** The connection was lost while the server was saving: it may have. */
  saveUnconfirmed?: boolean;
}

export interface DiagramStreamMessage {
  status: DiagramStreamStatus;
  source_file_count?: number;
  session_id?: string;
  message?: string;
  /** Shown to the visitor for the rest of the run: a backup model took over. */
  notice?: string;
  cost_summary?: GenerationCostSummary;
  quota_reset_at?: string;
  chunk?: string;
  explanation?: string;
  diagram?: string;
  graph?: DiagramGraph;
  graph_attempts?: GraphAttemptAudit[];
  error?: string;
  error_code?: string;
  validation_error?: string;
  failure_stage?: string;
  latest_session_audit?: GenerationSessionAudit;
  generated_at?: string;
  persistence_warning?: string;
  /** Terminal messages only: whether the run used the visitor's own AI key. */
  used_own_key?: boolean;
  /** Terminal messages only, once GitHub has confirmed the repository. */
  repository_visibility?: RepositoryVisibility;
}

export type RepositoryVisibility = "public" | "private";

export interface StreamGenerationParams {
  username: string;
  repo: string;
  signal?: AbortSignal;
  /** The last run, if its connection was lost: its diagram is looked for first. */
  lostRun?: GenerationRun;
}

export interface DiagramStateResponse {
  diagram: string | null;
  explanation: string | null;
  graph: DiagramGraph | null;
  latestSessionAudit: GenerationSessionAudit | null;
  lastSuccessfulAt: string | null;
  /** Which store a saved diagram came from (absent when nothing is saved). */
  visibility?: RepositoryVisibility;
  /** "owner/Repo" as GitHub spells it, when the stored diagram knows. */
  githubName?: string;
}
