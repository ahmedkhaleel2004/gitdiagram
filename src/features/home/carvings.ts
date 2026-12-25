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
 * that can't start or fails is logged, and the page carves the lot.
 */

/** Where an example goes: the part of the slab it may use. */
export interface Slab {
  area: FrameArea;
  stacked: boolean;
}

export interface Carved {
  path: HomeExamplePath;
  stacked: boolean;
  carving: Carving | null;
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

/** The carving for this slab, made here and now if it isn't yet. */
export function carvingNow(
  path: HomeExamplePath,
  slab: Slab,
  measure: Measure,
): Carved {
  return (
    readyCarving(path, slab) ??
    keep(keyOf(path, slab), {
      path,
      stacked: slab.stacked,
      carving: carveBest(jobFor(path, slab), measure),
    })
  );
}

/** The page carves this long before it draws a frame or answers a click. */
const TURN_MS = 16;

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

  const made = ({ key, path, slab }: Want, carving: Carving | null) => {
    busy = false;
    wants = wants.filter((want) => want.key !== key);
    onCarved(keep(key, { path, stacked: slab.stacked, carving }));
    next();
  };

  const failed = (reason: unknown) => {
    if (stopped || state === "failed") return;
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
      if (first && performance.now() - turn > TURN_MS) {
        await nextTurn();
        turn = performance.now();
      }
    }
  };
  const carveHere = async (want: Want) => {
    const carving = await stepThrough(want).catch((error: unknown) => {
      console.error(`[gitdiagram] Could not carve ${want.path}:`, error);
      return null;
    });
    if (carving !== undefined) made(want, carving);
    else {
      busy = false;
      next();
    }
  };

  const start = () => {
    state = "starting";
    try {
      worker = new Worker(new URL("./carve.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = ({ data }: MessageEvent<CarveAnswer>) => {
        if (stopped) return;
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
    asked = want;
    const job = jobFor(want.path, want.slab);
    worker!.postMessage({
      job,
      widths: widthsFor(job.layout, want.measure),
      size: want.measure.size,
    } satisfies CarveRequest);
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
      worker?.terminate();
    },
  };
}
