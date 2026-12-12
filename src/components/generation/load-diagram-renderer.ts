import { startElkWorker } from "~/features/diagram/elk-in-worker";
import { fetchStoredLayout } from "~/features/diagram/stored-layout";

/**
 * Fetches the diagram viewer's code. With `storedLayout` (a public diagram
 * laid out ahead of time, stored-layout.ts) the viewer draws that, and the
 * code that lays diagrams out (Mermaid, ELK: most of the weight) is fetched
 * only if the stored layout turns out to be missing. `drawn`: the page
 * came with its layout (first-drawing.ts), so nothing more is fetched.
 */
export const loadDiagramRenderer = (
  storedLayout?: string | null,
  drawn = false,
) => {
  // Drawn from what the page came with: nothing more to fetch.
  if (drawn) return import("~/components/mermaid-diagram");
  if (storedLayout)
    void fetchStoredLayout(storedLayout).then((stored) => {
      if (!stored.body) loadDiagramEngine();
    });
  else loadDiagramEngine();
  return import("~/components/mermaid-diagram");
};

/** Mermaid, its flowchart, ELK (in its worker) and the layout font. */
export function loadDiagramEngine() {
  startElkWorker();
  void import("~/features/diagram/compute-layout")
    .then((module) =>
      Promise.all([module.loadMermaid(), module.loadLayoutFont()]),
    )
    .catch(() => {
      // The viewer asks again when it lays the diagram out, and reports a
      // failure itself.
    });
  void loadMermaidFlowchartEngine();
}

/**
 * Mermaid fetches its flowchart code only once it starts drawing, and ELK,
 * its layout engine (the biggest piece), only once that flowchart lays
 * out: two more round trips after Mermaid itself, each a second or more on
 * a slow phone. Asked for here, all three come down together. The names
 * are Mermaid's own (load-diagram-renderer.test.ts keeps them in step).
 */
function loadMermaidFlowchartEngine() {
  return Promise.all([
    import("mermaid/dist/chunks/mermaid.core/flowDiagram-JAYNFW54.mjs"),
    import("mermaid/dist/chunks/mermaid.core/elk-O5DQBFGD.mjs"),
  ]).catch(() => {
    // Mermaid asks again when it draws, and reports a failure itself.
  });
}
