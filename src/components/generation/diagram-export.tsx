"use client";

import { useRef } from "react";
import { useToolbarMenu } from "./use-toolbar-menu";
import {
  ChevronDown,
  Code2,
  Copy,
  Download,
  Image as ImageIcon,
  ImageDown,
} from "lucide-react";
import type { PngDrawing } from "~/features/diagram/export";
import { withGitDiagramCredit } from "~/features/diagram/mermaid-credit";
import { readmeMarkdown, type ReadmeEmbed } from "~/features/diagram/readme";
import { captureAnalyticsEvent } from "~/lib/analytics-client";
import { TooltipProvider } from "~/components/ui/tooltip";
import { ExportAction } from "./export-action";
import styles from "./workspace.module.css";

/** What Download PNG draws: the diagram as shown, on its own background. */
type ExportableDiagram = PngDrawing & { background: string };

/** Reads the diagram for Download PNG (its painter may load on demand). */
export type GetExportableDiagram = () =>
  ExportableDiagram | null | Promise<ExportableDiagram | null>;

/** Download PNG, Copy Mermaid and, for a stored public diagram, README
 * embeds: the Export menu's keys. */
function ExportOptions({
  repository,
  diagram,
  getDiagram,
  readme,
}: {
  repository: string;
  diagram: string;
  getDiagram: GetExportableDiagram;
  readme?: { owner: string; repo: string };
}) {
  const shared = (method: string) =>
    captureAnalyticsEvent("diagram_shared", {
      method,
      repository: readme ? `${readme.owner}/${readme.repo}` : null,
    });
  const copyReadme = async (kind: ReadmeEmbed) => {
    if (!readme) return;
    await navigator.clipboard.writeText(
      readmeMarkdown(readme.owner, readme.repo, kind),
    );
    shared(`readme_${kind}`);
  };
  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={300}>
      <div className={styles.exportOptions}>
        <ExportAction
          label="Download PNG"
          busyLabel="Drawing PNG…"
          successLabel="Downloaded"
          announcement="PNG downloaded"
          description="Save a high-resolution image of the diagram"
          errorMessage="Download failed. Try again."
          icon={ImageDown}
          onAction={async () => {
            const drawing = await getDiagram();
            if (!drawing) throw new Error("Diagram not ready");
            // Let the pressed key paint before allocating and drawing a
            // multi-megapixel canvas. Clipboard actions stay in the gesture.
            await new Promise<void>((resolve) => {
              requestAnimationFrame(() => window.setTimeout(resolve, 0));
            });
            // Loaded with the first download, as the painter is.
            const { exportDiagramPng } =
              await import("~/features/diagram/export");
            await exportDiagramPng(drawing, drawing.background, repository);
            shared("png");
          }}
        />
        <ExportAction
          label="Copy Mermaid"
          successLabel="Copied"
          announcement="Mermaid copied"
          description="Copy the editable Mermaid diagram code"
          errorMessage="Copy failed. Try again."
          icon={Copy}
          onAction={async () => {
            await navigator.clipboard.writeText(
              withGitDiagramCredit(diagram, repository),
            );
            shared("mermaid");
          }}
        />
        {readme && (
          <>
            <ExportAction
              label="README picture"
              successLabel="Copied"
              announcement="README picture copied"
              description="Copy Markdown for a picture of this diagram that opens it. It updates when the diagram does."
              errorMessage="Copy failed. Try again."
              icon={ImageIcon}
              onAction={() => copyReadme("picture")}
            />
            <ExportAction
              label="README badge"
              successLabel="Copied"
              announcement="README badge copied"
              description="Copy Markdown for a README badge that opens this diagram"
              errorMessage="Copy failed. Try again."
              icon={Code2}
              onAction={() => copyReadme("badge")}
            />
          </>
        )}
      </div>
    </TooltipProvider>
  );
}

export function DiagramExport({
  repository,
  diagram,
  getDiagram,
  disabled = false,
  readme,
}: {
  /** owner/repo: both exports link back to its page. */
  repository: string;
  diagram: string;
  /** The diagram on screen, ready to draw (null while none is). */
  getDiagram: GetExportableDiagram;
  disabled?: boolean;
  /** Offered only for a stored public diagram. */
  readme?: { owner: string; repo: string };
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { id, container, open, pointerMotion, toggle } = useToolbarMenu(
    trigger,
    disabled,
  );
  return (
    <div className={styles.exportControl} ref={container}>
      <button
        ref={trigger}
        type="button"
        className={styles.actionButton}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => toggle(event.detail)}
      >
        <Download size={13} aria-hidden="true" /> Export{" "}
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      <div
        id={id}
        className={styles.exportMenu}
        role="group"
        aria-label="Export diagram"
        data-open={open}
        data-motion={pointerMotion}
        aria-hidden={!open}
        inert={!open}
      >
        <ExportOptions
          repository={repository}
          diagram={diagram}
          getDiagram={getDiagram}
          readme={readme}
        />
      </div>
    </div>
  );
}
