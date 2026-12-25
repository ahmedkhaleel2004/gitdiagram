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
        if (!body) void loadDiagramEngine();
      });
    else void loadDiagramEngine();
  } else void loadDiagramEngine();
  return import("~/components/mermaid-diagram");
};

function savesData(): boolean {
  const { connection } = navigator as {
    connection?: { saveData?: boolean };
  };
  return connection?.saveData === true;
}

/**
 * Mermaid, its flowchart, ELK (in its worker) and the layout font. Resolves
 * once all have been tried: false if one did not come.
 */
export async function loadDiagramEngine(): Promise<boolean> {
  let worker = true;
  try {
    startElkWorker();
  } catch {
    // A browser that refuses the worker: ELK asks for it again when it lays
    // the diagram out, and the viewer reports the failure.
    worker = false;
  }
  const layout = import("~/features/diagram/compute-layout")
    .then((module) =>
      Promise.all([module.loadMermaid(), module.loadLayoutFont()]),
    )
    .then(
      ([, font]) => font,
      // The viewer asks again when it lays the diagram out, and reports a
      // failure itself.
      () => false,
    );
  const parts = await Promise.all([layout, loadMermaidFlowchartEngine()]);
  return worker && parts.every(Boolean);
}

/**
 * While the model writes a new diagram: fetches the engine and, once it is
 * here, runs it on small made-up diagrams (warm-diagram-layout.ts), so the
 * visitor's own is laid out by code that has run before. Returns what stops
 * it. Not with Data Saver on or in very little memory.
 */
export function warmDiagramEngine(): () => void {
  const { deviceMemory } = navigator as { deviceMemory?: number };
  if (savesData() || (deviceMemory ?? 8) < 2) return () => {};
  let stopped = false;
  let stop = () => {};
  void Promise.all([
    loadDiagramEngine(),
    import("~/components/warm-diagram-layout"),
  ])
    .then(([loaded, layout]) => {
      if (stopped) return;
      if (loaded) stop = layout.warmDiagramLayout();
      else
        console.warn(
          "[gitdiagram] The diagram engine did not load ahead, so it is not warmed up.",
        );
    })
    .catch((error: unknown) => {
      console.warn("[gitdiagram] Could not warm the diagram engine:", error);
    });
  return () => {
    stopped = true;
    stop();
  };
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
  ]).then(
    () => true,
    // Mermaid asks again when it draws, and reports a failure itself.
    () => false,
  );
}
