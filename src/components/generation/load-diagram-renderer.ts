import { startElkWorker } from "~/features/diagram/elk-in-worker";
import { fetchStoredLayout } from "~/features/diagram/stored-layout";

/**
 * Fetches the diagram viewer's code and what it needs to draw. `drawn`: the
 * page came with its layout (first-drawing.ts), so nothing more is fetched.
 * Else the code that lays diagrams out (Mermaid, ELK: most of the weight)
 * comes down too. A page names a `storedLayout` (stored-layout.ts) only when
 * its server had none to draw from, so that request nearly always misses:
 * both start at once, and the viewer still draws the layout if there is one.
 */
export const loadDiagramRenderer = (
  storedLayout?: string | null,
  drawn = false,
) => {
  // Drawn from what the page came with: nothing more to fetch.
  if (drawn) return import("~/components/mermaid-diagram");
  if (storedLayout) {
    // Asked for on every visit, even when this browser kept the layout and
    // the viewer won't ask: the miss is what gets the layout made.
    const stored = fetchStoredLayout(storedLayout);
    // With Data Saver on, a hit must not cost the engine's download.
    if (savesData())
      void stored.then(({ body }) => {
        if (!body) loadDiagramEngine();
      });
    else loadDiagramEngine();
  } else loadDiagramEngine();
  return import("~/components/mermaid-diagram");
};

function savesData(): boolean {
  const { connection } = navigator as {
    connection?: { saveData?: boolean };
  };
  return connection?.saveData === true;
}

/** Mermaid, its flowchart, ELK (in its worker) and the layout font. */
export function loadDiagramEngine() {
  try {
    startElkWorker();
  } catch {
    // A browser that refuses the worker: ELK asks for it again when it lays
    // the diagram out, and the viewer reports the failure.
  }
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
