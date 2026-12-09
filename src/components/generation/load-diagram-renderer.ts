import { startElkWorker } from "~/features/diagram/elk-in-worker";

export const loadDiagramRenderer = () => {
  startElkWorker();
  void loadMermaidFlowchartEngine();
  return import("~/components/mermaid-diagram");
};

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
