/** One generation, as the server and its stored result know it. */
export interface GenerationRun {
  sessionId: string;
  cancelToken: string;
}

/**
 * The connection to a run was lost, and the run is not known to have finished.
 * `run` lets the next try look for its diagram before paying for another.
 */
export class DiagramConnectionLostError extends Error {
  constructor(readonly run: GenerationRun) {
    super("Connection lost");
  }
}

/**
 * The server sends a keep-alive every 15 s from its first byte to its last
 * (SSE_HEARTBEAT_INTERVAL_MS in the stream route), and its checks before that
 * byte time out sooner than this. So two were missed, and five seconds more.
 */
export const LOST_AFTER_MS = 35_000;
/** One keep-alive missed. Also what a page that is back gives the server. */
const MISSED_ONE_MS = 20_000;
/** Whatever waited for a page that is back has reached it by now. */
const SETTLED_MS = 3_000;
const TICK_MS = 1_000;
/** A tick this late means the page or the computer was asleep. */
const LATE_TICK_MS = 3_000;

/**
 * Tells a dead connection from a slow run, by the time since the last byte
 * and never by a timer alone: a page that slept, or whose network was away,
 * gets time to read what is waiting for it first. A hidden page whose timers
 * hardly run looks asleep all along, and is judged once it is shown again.
 *
 * `onDoubt` is called once each time the page is back and a keep-alive is
 * missing; `onLost` once, after which nothing more is watched.
 */
export function watchConnection({
  onDoubt,
  onLost,
}: {
  onDoubt: () => void;
  onLost: () => void;
}): { heard: () => void; stop: () => void } {
  let heardAt = Date.now();
  let tickedAt = heardAt;
  let backAt = heardAt;
  let doubted = true;

  const back = (now: number) => {
    backAt = now;
    doubted = false;
  };
  // Once per silence: a network that keeps coming and going is a lost one.
  const online = () => {
    if (backAt <= heardAt) back(Date.now());
  };
  const stop = () => {
    clearInterval(timer);
    window.removeEventListener("online", online);
  };
  const timer = setInterval(() => {
    const now = Date.now();
    // The clock was set back: count from here.
    if (now < tickedAt) heardAt = backAt = now;
    if (now - tickedAt > LATE_TICK_MS) back(now);
    tickedAt = now;
    if (now >= Math.max(heardAt + LOST_AFTER_MS, backAt + MISSED_ONE_MS)) {
      stop();
      onLost();
    } else if (
      !doubted &&
      now >= Math.max(heardAt + MISSED_ONE_MS, backAt + SETTLED_MS)
    ) {
      doubted = true;
      onDoubt();
    }
  }, TICK_MS);
  window.addEventListener("online", online);

  return {
    heard: () => {
      heardAt = Date.now();
      doubted = true;
    },
    stop,
  };
}

export const pause = (ms: number) =>
  new Promise<unknown>((resolve) => setTimeout(resolve, ms));

/** Resolves once the browser is online, at the latest after `ms`. */
export const backOnline = (ms: number) =>
  navigator.onLine ||
  Promise.race([
    pause(ms),
    new Promise((resolve) =>
      window.addEventListener("online", resolve, { once: true }),
    ),
  ]);
