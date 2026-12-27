import type { Measure } from "~/components/e6/carved-geometry";

import {
  carveBest,
  carveSteps,
  widthsFor,
  type CarveJob,
  type Carving,
} from "./carve";
import type { CarveAnswer, CarveRequest } from "./carve.worker";
import { HOME_EXAMPLES, type HomeExamplePath } from "./examples";
import type { FrameArea } from "./frame";
import { HOME_LAYOUTS } from "./layouts";

/*
 * The home page's carvings, kept, and who works them out: a worker, so the
 * page stays free while it loads and while its window is resized. Until the
 * worker is up, the example being looked at is carved on the page itself, in
 * short steps: a visitor never waits for the worker's download, and it only
 * starts once the first example is made, so the two don't compete. A worker
 * that can't start, fails or goes quiet is logged once, and the page carves
 * the lot. What can't be carved at all is logged and never shown: the slab
 * keeps what it had, or takes the next example.
 */

/** Where an example goes: the part of the slab it may use. */
export interface Slab {
  area: FrameArea;
  stacked: boolean;
}

export interface Carved {
  path: HomeExamplePath;
  stacked: boolean;
  carving: Carving;
}

/** Each example carved for a slab once: pointing back at a pill, or at one
 *  carved ahead, shows it at once. */
const CARVINGS = new Map<string, Carved>();
const keyOf = (path: HomeExamplePath, { area }: Slab) =>
  [
    path,
    ...[area.left, area.right, area.top, area.bottom].map(Math.round),
  ].join("|");

function keep(key: string, carved: Carved) {
  // A window resized many times keeps only its latest slabs.
  if (CARVINGS.size > 24) CARVINGS.clear();
  CARVINGS.set(key, carved);
  return carved;
}

function jobFor(path: HomeExamplePath, { area, stacked }: Slab): CarveJob {
  const focusGroup = HOME_EXAMPLES.find((one) => one.path === path)!.focus;
  return { layout: HOME_LAYOUTS[path], focusGroup, area, stacked };
}

/** The carving for this slab, if it is made already. */
export const readyCarving = (path: HomeExamplePath, slab: Slab) =>
  CARVINGS.get(keyOf(path, slab));

const couldNotCarve = (path: HomeExamplePath, error: unknown) =>
  console.error(`[gitdiagram] Could not carve ${path}:`, error);

/** The carving for this slab, made here and now if it isn't yet; null when
 *  it can't be. */
export function carvingNow(
  path: HomeExamplePath,
  slab: Slab,
  measure: Measure,
): Carved | null {
  const ready = readyCarving(path, slab);
  if (ready) return ready;
  try {
    const carving = carveBest(jobFor(path, slab), measure);
    return keep(keyOf(path, slab), { path, stacked: slab.stacked, carving });
  } catch (error) {
    couldNotCarve(path, error);
    return null;
  }
}

/** The page carves this long before it draws a frame or answers a click. */
const TURN_MS = 16;

/** A worker that takes longer than this to answer is given up: several times
 *  what its first carving takes on a slow, busy laptop. What was on show
 *  stays until then. */
const ANSWER_MS = 3_000;
/** And one that takes longer than this to download and start. */
const START_MS = 10_000;

/** Lets the page draw and answer, then goes on as soon as it can. */
function nextTurn(): Promise<void> {
  const { scheduler } = globalThis as {
    scheduler?: { yield?: () => Promise<void> };
  };
  return (
    scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0))
  );
}

/** Goes on when the page has nothing else to do. */
const whenIdle = () =>
  new Promise<void>((resolve) => {
    if (window.requestIdleCallback) window.requestIdleCallback(() => resolve());
    else window.setTimeout(resolve, 20);
  });

interface Want {
  key: string;
  path: HomeExamplePath;
  slab: Slab;
  measure: Measure;
  /** Being looked at (or about to be), not made ahead. */
  first: boolean;
}

export interface Carver {
  /** Makes these for this slab, in this order, in place of anything asked
   *  for earlier. */
  want(paths: readonly HomeExamplePath[], slab: Slab, measure: Measure): void;
  stop(): void;
}

/** Makes carvings, one at a time. `onCarved` hears of each carving as it is made. */
export function startCarver(onCarved: (carved: Carved) => void): Carver {
  let worker: Worker | null = null;
  let state: "off" | "starting" | "ready" | "failed" = "off";
  let stopped = false;
  let wants: Want[] = [];
  /** One at a time, so what a resize no longer needs is never queued. */
  let busy = false;
  /** What the worker is on. */
  let asked: Want | null = null;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  const made = ({ key, path, slab }: Want, carving: Carving) => {
    busy = false;
    wants = wants.filter((want) => want.key !== key);
    onCarved(keep(key, { path, stacked: slab.stacked, carving }));
    next();
  };

  /** It can't be carved: on to the next, and tried again when next asked
   *  for. */
  const passOver = ({ key, path }: Want, error: unknown) => {
    couldNotCarve(path, error);
    busy = false;
    wants = wants.filter((want) => want.key !== key);
    next();
  };

  const failed = (reason: unknown) => {
    if (stopped || state === "failed") return;
    clearTimeout(deadline);
    console.warn(
      "[gitdiagram] The home page's diagrams are carved on the page, without a worker:",
      reason,
    );
    worker?.terminate();
    state = "failed";
    if (asked) {
      asked = null;
      busy = false;
    }
    next();
  };

  const giveUpAfter = (ms: number, what: string) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => failed(`no ${what} in ${ms} ms`), ms);
  };

  /** On the page, a step at a time; undefined when something else is
   *  wanted by now, or nothing. */
  const stepThrough = async ({ key, path, slab, measure, first }: Want) => {
    const steps = carveSteps(jobFor(path, slab), measure);
    let turn = performance.now();
    for (;;) {
      if (!first) await whenIdle();
      if (stopped || wants[0]?.key !== key) return undefined;
      const step = steps.next();
      if (step.done) return step.value;
      // A tab in the background has nothing to draw, and its pauses can take
      // a second each.
      if (first && !document.hidden && performance.now() - turn > TURN_MS) {
        await nextTurn();
        turn = performance.now();
      }
    }
  };
  const carveHere = async (want: Want) => {
    let carving: Carving | undefined;
    try {
      carving = await stepThrough(want);
    } catch (error) {
      passOver(want, error);
      return;
    }
    if (carving) {
      made(want, carving);
      return;
    }
    busy = false;
    next();
  };

  const start = () => {
    state = "starting";
    try {
      // Built as a classic worker whatever this says (Turbopack drops the
      // type), so it runs wherever the page's own code does.
      worker = new Worker(new URL("./carve.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = ({ data }: MessageEvent<CarveAnswer>) => {
        // Given up already: too late.
        if (stopped || state === "failed") return;
        clearTimeout(deadline);
        if (data.ready) {
          state = "ready";
          next();
          return;
        }
        if (data.error !== undefined) {
          failed(data.error);
          return;
        }
        const want = asked!;
        asked = null;
        made(want, data.carving);
      };
      worker.onerror = (event) => {
        // Handled here: it is not an unhandled error of the page.
        event.preventDefault();
        failed(event.message || "it did not start");
      };
      giveUpAfter(START_MS, "start");
    } catch (error) {
      failed(error);
    }
  };

  const next = () => {
    if (stopped || busy) return;
    wants = wants.filter(({ key }) => !CARVINGS.has(key));
    const want = wants[0];
    if (!want) return;
    if (!want.first) {
      // What is made ahead waits for the worker.
      if (state === "off") start();
      if (state === "starting") return;
    }
    // Starting it failed at once: that went on to the next by itself.
    if (busy) return;
    busy = true;
    if (state !== "ready") {
      void carveHere(want);
      return;
    }
    const job = jobFor(want.path, want.slab);
    const { measure } = want;
    let request: CarveRequest;
    try {
      const widths = widthsFor(job.layout, measure);
      request = { job, widths, size: measure.size };
    } catch (error) {
      passOver(want, error);
      return;
    }
    asked = want;
    giveUpAfter(ANSWER_MS, "answer");
    try {
      worker!.postMessage(request);
    } catch (error) {
      failed(error);
    }
  };

  return {
    want(paths, slab, measure) {
      wants = paths.map((path, index) => ({
        key: keyOf(path, slab),
        path,
        slab,
        measure,
        first: index === 0,
      }));
      next();
    },
    stop() {
      stopped = true;
      clearTimeout(deadline);
      worker?.terminate();
    },
  };
}
