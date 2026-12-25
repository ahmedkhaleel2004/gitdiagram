import { createSharedMeasure } from "~/components/e6/carved-diagram";
import { VIEWER_TEXT } from "~/components/mermaid-diagram-carving";
import { realLayout } from "~/components/real-layout";
import { computeCarvedLayout } from "~/features/diagram/compute-layout";

/*
 * The first diagram a page lays out runs Mermaid and ELK cold: the browser
 * compiles their code on the way, over half a second on a phone. While the
 * model still writes a new diagram, small made-up ones are laid out here
 * first, out of sight, so the visitor's own finds that code compiled and
 * ELK's worker awake. (Carving one too was measured: it saved nothing.)
 *
 * It must never cost the visitor anything: the work is cut into short
 * pieces, each run once a page, when the browser is idle and nobody has
 * just touched the page. The real diagram drops whatever is left.
 */

// Together they use what the compiler writes (src/server/generate/graph.ts):
// every shape, groups, files, links, tones, plain, dashed, unlabelled and
// returning connections, a name long enough to wrap. Smallest first, which
// spreads the cost: the first alone compiles most of the parser.
const MADE_UP_DIAGRAMS = [
  `flowchart TD

node_a["One"]
`,
  `flowchart TD

node_a["One<br/>[one.ts]"]
node_b(("Two"))
node_b -->|"opens"| node_a
`,
  `flowchart TD

subgraph group_a["A group"]
  node_a["A part with quite a long name to wrap<br/>[a-long-file-name.ts]"]
  node_b["Another part"]
end

subgraph group_b["More"]
  node_c[("Store<br/>[store.ts]")]
  node_d{{"Service"}}
end

node_u(("Visitor"))

node_u -->|"opens"| node_a
node_a -->|"calls on"| node_b
node_b -.->|"reads from"| node_c
node_d -.-> node_c
node_b -->|"asks"| node_d
node_d -->|"goes back"| node_a

click node_a "https://github.com/owner/repo/blob/main/a-long-file-name.ts"
classDef toneBlue fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
class node_a,node_b toneBlue
`,
];

/** This long after a touch, a key or the wheel, the page is the visitor's. */
const AFTER_INPUT_MS = 400;
/** Between pieces, in a browser that cannot say when it is idle (Safari). */
const REST_MS = 100;
const INPUTS = ["pointerdown", "touchmove", "touchend", "wheel", "keydown"];

/** What is left to do on this page, in order. */
const left: (() => Promise<unknown>)[] = [
  ...MADE_UP_DIAGRAMS.map(
    (chart) => () =>
      computeCarvedLayout(chart, { cancelled: () => realLayout.begun }),
  ),
  // What the carving measures names with, once the site's fonts are in.
  () => createSharedMeasure(VIEWER_TEXT),
];
/** The piece under way; it cannot be cut short. */
let underWay: Promise<unknown> = Promise.resolve();

/**
 * Runs the pieces left, one idle moment each, until the returned function
 * is called. Call it once the engine's code is here.
 */
export function warmDiagramLayout(): () => void {
  let stopped = false;
  let cancelWait = () => {};
  let lastInput = Number.NEGATIVE_INFINITY;
  const onInput = () => {
    lastInput = performance.now();
  };
  for (const type of INPUTS)
    window.addEventListener(type, onInput, { passive: true, capture: true });
  const stop = () => {
    stopped = true;
    cancelWait();
    for (const type of INPUTS)
      window.removeEventListener(type, onInput, { capture: true });
  };

  const wait = (ms: number) => {
    const timer = window.setTimeout(next, ms);
    cancelWait = () => window.clearTimeout(timer);
  };
  const next = () => {
    if (typeof window.requestIdleCallback !== "function") {
      run();
      return;
    }
    const idle = window.requestIdleCallback(run);
    cancelWait = () => window.cancelIdleCallback(idle);
  };
  const run = () => {
    if (stopped) return;
    // The real diagram goes first, and warms the rest itself.
    if (realLayout.begun) left.length = 0;
    const sinceInput = performance.now() - lastInput;
    if (sinceInput < AFTER_INPUT_MS) {
      wait(AFTER_INPUT_MS - sinceInput);
      return;
    }
    const piece = left.shift();
    if (!piece) {
      stop();
      return;
    }
    underWay = piece()
      .catch((error: unknown) => {
        // The real diagram is laid out as if this had never run, and
        // reports a failure of its own.
        left.length = 0;
        console.warn(
          "[gitdiagram] Could not warm the diagram layout up:",
          error,
        );
      })
      .then(() => {
        if (!stopped) wait(REST_MS);
      });
  };
  // A run stopped and started again may find a piece of the first one still
  // under way.
  void underWay.then(() => {
    if (!stopped) wait(REST_MS);
  });
  return stop;
}
