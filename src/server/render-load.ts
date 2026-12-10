import "server-only";

// Video segment renders running in this process (a render container). Paid
// films come first: the diagram layout route (src/server/diagram-layout/)
// turns new work away while any is running. Kept on globalThis because
// routes are bundled apart, so module state would not be shared between
// them (as drain.ts does).

const state = ((
  globalThis as { __gitdiagramVideoSegments?: { count: number } }
).__gitdiagramVideoSegments ??= { count: 0 });

/** Counts a segment render until the returned function is called (once). */
export function beginVideoSegment(): () => void {
  state.count++;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    state.count--;
  };
}

export const videoSegmentsRunning = () => state.count;
