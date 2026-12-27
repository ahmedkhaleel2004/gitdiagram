import ElkApi from "elkjs/lib/elk-api.js";
import type {
  ELK as ElkEngine,
  ElkLayoutArguments,
  ElkNode,
} from "elkjs/lib/elk-api.js";

import { sendable, writeBack } from "./elk-in-worker";
import { ENGINE_FAILED, firstElkWorker } from "./elk-start";

/*
 * What Mermaid's ELK import is in the browser build (next.config.js,
 * turbopack.resolveAlias): elk-in-worker.ts's layout, which waits for its
 * worker for ever, with an end to the waiting. A worker says nothing when
 * its script stalls or the browser kills it, so the visitor's diagram, its
 * graph already here, never drew.
 *
 * A worker that fails to load, or does not answer in time, is replaced once
 * by ELK's script fetched afresh; one lost during a layout too, and the
 * layout is done again. Then the layout fails with ENGINE_FAILED, and the
 * page offers to draw it again.
 *
 * Kept out of elk-in-worker.ts, whose hash is part of the layout version:
 * the same ELK gets the same graph, so no layout changes. That file's own
 * worker is unused in the site now; drop it with the next layout version.
 */

/** For the page's first worker to load, from when it was started. */
const FIRST_MS = 15_000;
/** At least this long for it to answer, however long ago that was. */
const ANSWER_MS = 2_000;
/** A download that brings nothing for this long has stalled. A slow one
 *  that keeps coming never has. */
const STALL_MS = 10_000;
/** For a downloaded script to start, and for one layout. The slowest real
 *  diagram takes under 1 s, some 5 s on a very slow phone. */
const WORK_MS = 20_000;

/** The worker is gone or silent (not an answer of ELK's own). */
class WorkerLost extends Error {}

interface Engine {
  elk: ElkEngine;
  /** Rejects when the worker fails. */
  lost: Promise<never>;
  /** ELK's script has loaded and answers. */
  ready: Promise<Engine>;
  stop(): void;
}

function engineFrom(worker: Worker, failure?: string): Engine {
  const lost = new Promise<never>((_, reject) => {
    const lose = (reason: string) => reject(new WorkerLost(reason));
    if (failure) lose(failure);
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      lose(event.message || "the browser refused the worker");
    });
  });
  lost.catch(() => {});
  const elk = new ElkApi({ workerFactory: () => worker });
  const engine: Engine = {
    elk,
    lost,
    ready: Promise.race([elk.knownLayoutAlgorithms(), lost]).then(() => engine),
    stop: () => worker.terminate(),
  };
  engine.ready.catch(() => {});
  return engine;
}

function within<T>(work: Promise<T>, ms: number, late: string): Promise<T> {
  let timer = 0;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new WorkerLost(late)), ms);
    }),
  ]).finally(() => window.clearTimeout(timer));
}

/** ELK's script, from an address no cache remembers a failure of. */
async function download(): Promise<Blob> {
  const url = new URL(
    new URL("elkjs/lib/elk-worker.min.js", import.meta.url),
    location.href,
  );
  url.searchParams.set("again", Date.now().toString(36));
  const abort = new AbortController();
  const next = <T>(step: Promise<T>) =>
    within(step, STALL_MS, "its download stalled");
  try {
    const response = await next(fetch(url, { signal: abort.signal }));
    // chunk-reload.ts knows these words: a stored diagram's page reloads
    // once, for the code of a newer deploy.
    if (!response.ok)
      throw new Error(`its script is missing (${response.status})`);
    const reader = response.body!.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      const { done, value } = await next(reader.read());
      if (done) return new Blob(parts, { type: "text/javascript" });
      parts.push(value);
    }
  } catch (error) {
    abort.abort();
    throw error;
  }
}

/** Runs what was downloaded, so nothing is left to fetch. */
async function freshEngine(): Promise<Engine> {
  const address = URL.createObjectURL(await download());
  try {
    const engine = engineFrom(new Worker(address));
    try {
      return await within(engine.ready, WORK_MS, "it did not start");
    } catch (error) {
      engine.stop();
      throw error;
    }
  } finally {
    URL.revokeObjectURL(address);
  }
}

const why = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The page's first worker: undefined until asked for, null once lost. */
let first: Engine | null | undefined;

async function openEngine(): Promise<Engine> {
  if (first === undefined) {
    try {
      const { worker, at, failure } = firstElkWorker();
      first = engineFrom(worker, failure);
      return await within(
        first.ready,
        Math.max(ANSWER_MS, at + FIRST_MS - performance.now()),
        "it did not answer in time",
      );
    } catch (error) {
      first ??= null;
      console.warn(
        `[gitdiagram] The layout engine's worker did not load (${why(error)}); fetching it again.`,
      );
    }
  }
  const slow = first;
  const fresh = freshEngine();
  try {
    if (!slow) return await fresh;
    // The first may only have been slow: whichever is here sooner.
    const engine = await Promise.race([slow.ready.catch(() => fresh), fresh]);
    if (engine === slow)
      void fresh.then(
        (spare) => spare.stop(),
        () => {},
      );
    else {
      slow.stop();
      first = null;
    }
    return engine;
  } catch (error) {
    throw new Error(`${ENGINE_FAILED}: ${why(error)}`);
  }
}

let opening: Promise<Engine> | null = null;

/** The one engine behind every layout; asked for afresh after a failure. */
function currentEngine(): Promise<Engine> {
  if (!opening) {
    const mine = openEngine();
    opening = mine;
    mine.catch(() => {
      if (opening === mine) opening = null;
    });
  }
  return opening;
}

/** Mermaid's `new ELK()`. */
export default class GuardedElk {
  async layout(graph: ElkNode, args?: ElkLayoutArguments): Promise<ElkNode> {
    const sent = sendable(graph) as ElkNode;
    for (let again = false; ; again = true) {
      const from = currentEngine();
      const engine = await from;
      try {
        const laidOut = await within(
          Promise.race([engine.elk.layout(sent, args), engine.lost]),
          WORK_MS,
          "it stopped answering",
        );
        writeBack(graph, sent, laidOut);
        return graph;
      } catch (error) {
        // ELK's own answer: the diagram, not the worker.
        if (!(error instanceof WorkerLost)) throw error;
        engine.stop();
        if (first === engine) first = null;
        if (opening === from) opening = null;
        if (again) throw new Error(`${ENGINE_FAILED}: ${error.message}`);
        console.warn(
          `[gitdiagram] The layout engine's worker was lost (${error.message}); laying the diagram out again.`,
        );
      }
    }
  }
}
