"use client";

import { useEffect, useState } from "react";

import {
  CarvedDiagram,
  useCarvedGeometry,
} from "~/components/e6/carved-diagram";
import { Skeleton } from "~/components/ui/skeleton";
import type { CarvedLayout } from "~/features/diagram/carved-layout";
import styles from "./browse-catalog.module.css";

/** The preview's diagram area, the same in every state so the card never jumps. */
const PREVIEW_BODY_CLASS = "h-[268px]";
const PREVIEW_BODY = { width: 404, height: 268, padding: 14 };
/** Below this the keys turn to specks: show part of the diagram instead. */
const MIN_PREVIEW_SCALE = 0.3;

/** Layouts already carved this visit, by diagram source (most recent last). */
const MAX_CACHED_LAYOUTS = 40;
const layoutCache = new Map<string, CarvedLayout>();

/** Loads what a carving needs, ahead of the first hover. */
export function preloadCarvedPreview() {
  void import("mermaid");
  void import("dompurify");
}

/**
 * Renders the diagram with Mermaid off screen, as the repository page does,
 * then reads its layout for the carved renderer: the same parts, groups and
 * connections, in the site's own material.
 */
async function carveSource(chart: string): Promise<CarvedLayout> {
  const known = layoutCache.get(chart);
  if (known) return known;
  const [
    { default: mermaid },
    { default: DOMPurify },
    { buildMermaidConfig, MERMAID_SVG_SANITIZE_OPTIONS },
    { enforceSafeMermaidLinks, sanitizeMermaidSourceForRender },
    { createHiddenRenderTarget, withDomNodesSerializingSafely },
    { extractLayout },
  ] = await Promise.all([
    import("mermaid"),
    import("dompurify"),
    import("~/features/diagram/mermaid-config"),
    import("~/features/diagram/mermaid-security"),
    import("~/components/mermaid-diagram-helpers"),
    import("~/features/diagram/extract-layout"),
  ]);
  mermaid.initialize(buildMermaidConfig({ isDark: false }));
  const target = createHiddenRenderTarget(1200);
  try {
    const { svg } = await withDomNodesSerializingSafely(() =>
      mermaid.render(
        `browse-preview-${Math.random().toString(36).slice(2)}`,
        sanitizeMermaidSourceForRender(chart),
        target,
      ),
    );
    target.innerHTML = DOMPurify.sanitize(svg, MERMAID_SVG_SANITIZE_OPTIONS);
    enforceSafeMermaidLinks(target);
    const element = target.querySelector("svg");
    if (!element) throw new Error("The preview render has no diagram.");
    const layout = extractLayout(element, { source: chart });
    if (!layout.nodes.length) throw new Error("The preview has no parts.");
    layoutCache.set(chart, layout);
    while (layoutCache.size > MAX_CACHED_LAYOUTS) {
      const oldest = layoutCache.keys().next().value;
      if (oldest === undefined) break;
      layoutCache.delete(oldest);
    }
    return layout;
  } finally {
    target.remove();
  }
}

type Carving =
  { chart: string; layout: CarvedLayout } | { chart: string; error: true };

function CarvedPreview({
  chart,
  onFailed,
}: {
  chart: string;
  onFailed: () => void;
}) {
  const [carving, setCarving] = useState<Carving | null>(() => {
    const layout = layoutCache.get(chart);
    return layout ? { chart, layout } : null;
  });
  const current = carving?.chart === chart ? carving : null;

  useEffect(() => {
    let cancelled = false;
    carveSource(chart)
      .then((layout) => {
        if (!cancelled) setCarving({ chart, layout });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("Browse preview could not be carved:", error);
        setCarving({ chart, error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [chart]);

  const failed = current !== null && "error" in current;
  useEffect(() => {
    if (failed) onFailed();
  }, [failed, onFailed]);

  const geometry = useCarvedGeometry(
    current && "layout" in current ? current.layout : null,
    1,
  );

  if (!geometry) return <PreviewSkeleton />;
  const width = geometry.bounds.x1 + 16;
  const height = geometry.bounds.y1 + 16;
  const room = {
    width: PREVIEW_BODY.width - PREVIEW_BODY.padding * 2,
    height: PREVIEW_BODY.height - PREVIEW_BODY.padding * 2,
  };
  // The whole diagram when it can be shown legibly; a very large one is
  // shown from its top (where it starts), centred, cut off at the edges.
  const fit = Math.min(1, room.width / width, room.height / height);
  const scale = Math.max(fit, MIN_PREVIEW_SCALE);
  const tall = height * scale > room.height;
  const cropped = scale > fit;
  return (
    <div className={styles.previewCarved} data-cropped={cropped || undefined}>
      <CarvedDiagram
        geometry={geometry}
        rise={false}
        style={
          tall
            ? {
                top: PREVIEW_BODY.padding,
                transform: `translateX(-50%) scale(${scale})`,
                transformOrigin: "top center",
              }
            : { transform: `translate(-50%, -50%) scale(${scale})` }
        }
        className={styles.previewPlane}
      />
    </div>
  );
}

function PreviewSkeleton() {
  return (
    <div className={styles.previewSkeleton}>
      <Skeleton className={styles.previewSkeletonKey} />
      <Skeleton className={styles.previewSkeletonWide} />
      <Skeleton className={styles.previewSkeletonKey} />
    </div>
  );
}

interface BrowseDiagramPreviewProps {
  chart: string | null;
  repoLabel: string;
  status: "loading" | "ready" | "error";
}

export function BrowseDiagramPreview({
  chart,
  repoLabel,
  status,
}: BrowseDiagramPreviewProps) {
  const [failedChart, setFailedChart] = useState<string | null>(null);
  const slash = repoLabel.indexOf("/");
  const unavailable =
    status === "error" ||
    (status === "ready" && (!chart || failedChart === chart));

  return (
    <div
      aria-hidden="true"
      data-testid="mermaid-preview"
      className={styles.preview}
    >
      <div className={styles.previewHead}>
        <span className="e6-led" data-on={!unavailable} />
        <span className={styles.previewName}>
          <span className={styles.owner}>{repoLabel.slice(0, slash + 1)}</span>
          <span className={styles.repo}>{repoLabel.slice(slash + 1)}</span>
        </span>
        <span className={`e6-kicker ${styles.previewKicker}`}>Preview</span>
      </div>

      <div className={`e6-pocket ${styles.previewBody} ${PREVIEW_BODY_CLASS}`}>
        {unavailable ? (
          <div className={styles.previewStatus}>Preview unavailable.</div>
        ) : status === "loading" || !chart ? (
          <PreviewSkeleton />
        ) : (
          <CarvedPreview chart={chart} onFailed={() => setFailedChart(chart)} />
        )}
      </div>
    </div>
  );
}
