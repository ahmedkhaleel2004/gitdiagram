/*
 * The page's own, small part of running ELK in a worker: it starts the
 * worker, so ELK's script comes down with the rest of the layout engine.
 * What lays out with it, and copes when it does not come, is
 * elk-guarded.ts, which arrives with Mermaid.
 */

/** How the viewer's error starts when the layout engine could not be had. */
export const ENGINE_FAILED = "The layout engine did not load";

export interface StartedWorker {
  worker: Worker;
  at: number;
  /** Why it failed, if it did before anyone listened. */
  failure?: string;
}

let started: StartedWorker | null = null;

/** The page's first ELK worker, started now if it was not. */
export function firstElkWorker(): StartedWorker {
  if (started) return started;
  const first: StartedWorker = {
    worker: new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url)),
    at: performance.now(),
  };
  first.worker.addEventListener("error", (event) => {
    // Handled here, or chunk-reload.ts would reload the page before the
    // script was asked for again.
    event.preventDefault();
    first.failure = event.message || "the browser refused the worker";
  });
  return (started = first);
}

/** Starts the worker ahead of the first layout. */
export function startElkWorker(): void {
  if (typeof Worker !== "undefined") firstElkWorker();
}
