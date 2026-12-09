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

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/**
 * On a page that leads to diagrams (browse, home): once it has loaded and
 * the browser is idle, fetch the diagram viewer's code, so opening one
 * draws without first waiting on its ~700 KB (seconds on a slow phone).
 * Not with Data Saver on, nor on a 2G connection. Returns a cancel.
 */
export function warmDiagramRenderer(): () => void {
  const connection = (navigator as { connection?: NetworkInformation })
    .connection;
  if (connection?.saveData || /2g/.test(connection?.effectiveType ?? ""))
    return () => {};
  let cancelIdle = () => {};
  const start = () => {
    const warm = () => void loadDiagramRenderer();
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(warm, { timeout: 3000 });
      cancelIdle = () => window.cancelIdleCallback(handle);
    } else {
      const handle = window.setTimeout(warm, 1000);
      cancelIdle = () => window.clearTimeout(handle);
    }
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
  return () => {
    window.removeEventListener("load", start);
    cancelIdle();
  };
}
