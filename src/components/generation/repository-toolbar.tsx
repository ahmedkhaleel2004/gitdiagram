"use client";

import type { RefObject } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  Clapperboard,
  RotateCcw,
} from "lucide-react";
import { GitHubIcon } from "~/components/icons/github-icon";
import type { ExportableDiagram } from "./diagram-export";
import { DiagramExport } from "./diagram-export";
import { EditInMermaid } from "./edit-in-mermaid";
import { NewBadge } from "~/components/new-badge";
import styles from "./workspace.module.css";

export function RepositoryToolbar({
  repository,
  diagram,
  historyId,
  historyVisible,
  toggleHistory,
  zooming,
  toggleZoom,
  onRegenerate,
  regenerateDisabled,
  regenerateRef,
  getDiagram,
  pending,
  video,
  readme,
}: {
  repository: string;
  diagram: string;
  historyId: string;
  historyVisible: boolean;
  toggleHistory: () => void;
  zooming: boolean;
  toggleZoom: () => void;
  onRegenerate: () => void;
  regenerateDisabled: boolean;
  regenerateRef: RefObject<HTMLButtonElement | null>;
  getDiagram: () => ExportableDiagram | null;
  pending: boolean;
  video?: { id: string; open: boolean; toggle: () => void };
  readme?: { owner: string; repo: string };
}) {
  const [owner, name] = repository.split("/");
  return (
    <div className={styles.resultToolbar} data-video={Boolean(video)}>
      <div className={styles.identity}>
        <p className={styles.kicker}>
          <GitHubIcon width={12} height={12} aria-hidden="true" />
          Architecture diagram
        </p>
        <h1 className={styles.repositoryTitle}>
          <a
            href={`https://github.com/${repository}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span className={styles.owner}>{owner}</span>
            <span className={styles.slash}>/</span>
            <wbr />
            <span className={styles.name}>{name}</span>
            <ArrowUpRight
              className={styles.titleArrow}
              size={18}
              strokeWidth={2.2}
              aria-hidden="true"
            />
          </a>
        </h1>
      </div>
      <div className={styles.actions}>
        {video && (
          <button
            type="button"
            className={`${styles.actionButton} ${styles.primary} ${styles.videoToggle}`}
            aria-expanded={video.open}
            aria-controls={video.id}
            onClick={video.toggle}
          >
            <Clapperboard size={15} aria-hidden="true" />
            Video
            <NewBadge className={styles.videoBadge} />
          </button>
        )}
        <button
          type="button"
          className={styles.actionButton}
          disabled={pending}
          aria-expanded={historyVisible}
          aria-controls={historyId}
          onClick={toggleHistory}
        >
          Info <ChevronDown size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`${styles.actionButton} ${styles.zoomToggle}`}
          disabled={pending}
          aria-pressed={zooming}
          aria-label={zooming ? "Exit zoom" : "Enable zoom"}
          onClick={toggleZoom}
        >
          <span className="e6-led" aria-hidden="true" />
          Zoom
        </button>
        <DiagramExport
          repository={repository}
          diagram={diagram}
          getDiagram={getDiagram}
          disabled={pending}
          readme={readme}
        />
        <EditInMermaid
          repository={repository}
          diagram={diagram}
          disabled={pending}
        />
        <button
          ref={regenerateRef}
          type="button"
          className={`${styles.actionButton} ${styles.regenerate}`}
          disabled={regenerateDisabled || pending}
          title={
            regenerateDisabled
              ? "Regeneration is disabled for example repositories."
              : undefined
          }
          onClick={onRegenerate}
        >
          <RotateCcw size={14} aria-hidden="true" /> Regenerate
        </button>
      </div>
    </div>
  );
}
