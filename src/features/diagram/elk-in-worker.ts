import ElkApi from "elkjs/lib/elk-api.js";
import type {
  ELK as ElkEngine,
  ElkLayoutArguments,
  ElkNode,
} from "elkjs/lib/elk-api.js";

/*
 * ELK, Mermaid's layout engine, run in a Web Worker. Mermaid imports
 * `elkjs/lib/elk.bundled.js`, which runs ELK on the page's own thread: on a
 * phone its 1.6 MB of code and each layout held the page for seconds while
 * a diagram loaded. In the browser build that import comes here instead
 * (next.config.js, turbopack.resolveAlias): the same ELK code, in a worker.
 *
 * The bundled build hands ELK the caller's graph itself, and ELK writes the
 * layout into it; Mermaid reads it back from there as well as from the
 * result. A worker gets a copy, so the result is written back into the
 * caller's graph: Mermaid sees exactly what it saw before, and draws the
 * same diagram.
 */

let shared: ElkEngine | null = null;

function engine(): ElkEngine {
  shared ??= new ElkApi({
    workerFactory: () =>
      new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url)),
  });
  return shared;
}

/**
 * Starts the worker (and the download of ELK's code into it) ahead of the
 * first layout: the diagram viewer calls it when it asks for its code.
 */
export function startElkWorker(): void {
  if (typeof Worker !== "undefined") engine();
}

/**
 * What a worker can be sent: the graph's data without what it cannot copy
 * (Mermaid's nodes carry functions; ELK reads only its own keys, so it never
 * saw them). Shared and circular references stay shared.
 */
export function sendable(
  value: unknown,
  seen = new Map<object, unknown>(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value)
      copy.push(keep(item) ? sendable(item, seen) : null);
    return copy;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value))
    if (keep(item)) copy[key] = sendable(item, seen);
  return copy;
}

function keep(value: unknown): boolean {
  return (
    typeof value !== "function" &&
    typeof value !== "symbol" &&
    !(typeof Node !== "undefined" && value instanceof Node)
  );
}

/**
 * Writes the worker's result (`laidOut`, ELK's edit of `sent`) into the
 * caller's own graph (`target`), as ELK would have in place: changed and
 * new values land, keys ELK removed go, objects keep their identity, and
 * what was never sent stays as it was.
 */
export function writeBack(
  target: unknown,
  sent: unknown,
  laidOut: unknown,
  done = new Set<object>(),
): void {
  if (typeof target !== "object" || target === null || done.has(target)) return;
  done.add(target);
  if (Array.isArray(target) && Array.isArray(laidOut)) {
    const before = Array.isArray(sent) ? sent : [];
    target.length = laidOut.length;
    laidOut.forEach((value: unknown, index) => {
      if (sameKind(target[index], value))
        writeBack(target[index], before[index], value, done);
      else target[index] = value;
    });
    return;
  }
  if (!isPlainRecord(target) || !isPlainRecord(laidOut)) return;
  const before = isPlainRecord(sent) ? sent : {};
  for (const key of Object.keys(before))
    if (!(key in laidOut)) delete target[key];
  for (const [key, value] of Object.entries(laidOut)) {
    if (sameKind(target[key], value))
      writeBack(target[key], before[key], value, done);
    else target[key] = value;
  }
}

/** Both arrays, or both plain objects: written into, not replaced. */
function sameKind(a: unknown, b: unknown): boolean {
  return (
    (Array.isArray(a) && Array.isArray(b)) ||
    (isPlainRecord(a) && isPlainRecord(b))
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Mermaid's `new ELK()`: one shared worker behind every instance. */
export default class ELK {
  async layout(graph: ElkNode, args?: ElkLayoutArguments): Promise<ElkNode> {
    const sent = sendable(graph) as ElkNode;
    const laidOut = await engine().layout(sent, args);
    writeBack(graph, sent, laidOut);
    return graph;
  }
}
