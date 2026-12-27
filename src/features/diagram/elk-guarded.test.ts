import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ElkNode } from "elkjs/lib/elk-api.js";

type Message = { id: number; cmd: string; graph?: ElkNode };
/** How a worker behaves: answers, says nothing, fails to load, or is lost
 *  in a layout (with an error, or killed without a word). */
type Kind = "good" | "silent" | "refused" | "breaks" | "killed";

let kinds: Kind[] = [];
let workers: FakeWorker[] = [];

class FakeWorker extends EventTarget {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  terminated = false;
  kind: Kind;
  constructor(readonly address: string | URL) {
    super();
    this.kind = kinds.shift() ?? "good";
    workers.push(this);
    if (this.kind === "refused") setTimeout(() => this.fail("refused"));
  }
  fail(message: string) {
    const event = new Event("error", { cancelable: true });
    this.dispatchEvent(Object.assign(event, { message }));
    // Left alone, the page would reload itself (chunk-reload.ts).
    expect(event.defaultPrevented).toBe(true);
  }
  postMessage({ id, cmd, graph }: Message) {
    if (this.kind === "silent" || this.kind === "refused") return;
    if (cmd === "layout" && this.kind === "breaks") {
      setTimeout(() => this.fail("out of memory"));
      return;
    }
    if (cmd === "layout" && this.kind === "killed") return;
    const answer =
      cmd !== "layout"
        ? { id, data: [] }
        : graph?.id === "bad"
          ? { id, error: new Error("no such port") }
          : { id, data: { ...structuredClone(graph), x: 7 } };
    setTimeout(() => {
      if (!this.terminated) this.onmessage?.({ data: answer });
    });
  }
  terminate() {
    this.terminated = true;
  }
}

const script = () => new Response("elk");
const request = vi.fn<(url: URL) => Promise<Response>>();
const graph = (id = "root"): ElkNode => ({ id });

/** A new page: nothing started, nothing remembered. */
async function newPage() {
  vi.resetModules();
  const { default: Elk } = await import("./elk-guarded");
  const { startElkWorker } = await import("./elk-start");
  return { elk: new Elk(), startElkWorker };
}

interface Outcome {
  seconds: number;
  value?: unknown;
  error?: string;
}
/** What became of `work`, and after how many seconds. */
async function outcome(work: Promise<unknown>): Promise<Outcome> {
  const from = Date.now();
  let result: Outcome | null = null;
  const seconds = () => Math.floor((Date.now() - from) / 1000);
  work.then(
    (value) => (result = { seconds: seconds(), value }),
    (error: Error) => (result = { seconds: seconds(), error: error.message }),
  );
  for (let i = 0; i < 1200 && !result; i++)
    await vi.advanceTimersByTimeAsync(100);
  return result ?? { seconds: Infinity };
}

describe("the guarded ELK worker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    kinds = [];
    workers = [];
    request.mockReset().mockImplementation(async () => script());
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("fetch", request);
    URL.createObjectURL = () => "blob:elk";
    URL.revokeObjectURL = () => {};
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lays out as elk-in-worker.ts does, in the worker the page started", async () => {
    const { elk, startElkWorker } = await newPage();
    startElkWorker();
    const mine = graph();
    expect(await outcome(elk.layout(mine))).toMatchObject({ seconds: 0 });
    expect(workers).toHaveLength(1);
    expect(request).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();

    const { default: Unguarded, startElkWorker: start } =
      await import("./elk-in-worker");
    start();
    const theirs = graph();
    await outcome(new Unguarded().layout(theirs));
    expect(mine).toEqual(theirs);
    expect(mine).toMatchObject({ x: 7 });
  });

  it.each([
    ["its script fails to load", "refused", 0],
    ["it never answers", "silent", 15],
  ] as const)("fetches the script afresh when %s", async (_, kind, seconds) => {
    kinds = [kind];
    const { elk } = await newPage();
    expect(await outcome(elk.layout(graph()))).toMatchObject({
      seconds,
      value: { x: 7 },
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]![0].searchParams.get("again")).toBeTruthy();
    expect(workers[1]!.address).toBe("blob:elk");
  });

  it("also when the browser throws instead of making a worker", async () => {
    let refuse = true;
    vi.stubGlobal(
      "Worker",
      class extends FakeWorker {
        constructor(address: string) {
          if (refuse) {
            refuse = false;
            throw new Error("SecurityError");
          }
          super(address);
        }
      },
    );
    const { elk } = await newPage();
    expect(await outcome(elk.layout(graph()))).toMatchObject({
      value: { x: 7 },
    });
  });

  it("uses the first worker if it was only slow", async () => {
    kinds = ["silent"];
    request.mockImplementation(() => new Promise(() => {}));
    const { elk } = await newPage();
    const work = outcome(elk.layout(graph()));
    await vi.advanceTimersByTimeAsync(16_000);
    workers[0]!.kind = "good";
    workers[0]!.onmessage?.({ data: { id: 1, data: [] } });
    expect(await work).toMatchObject({ value: { x: 7 } });
    expect(workers).toHaveLength(1);
  });

  it("gives up plainly, then tries afresh when asked again", async () => {
    kinds = ["refused"];
    request.mockRejectedValue(new Error("offline"));
    const { elk } = await newPage();
    expect(await outcome(elk.layout(graph()))).toEqual({
      seconds: 0,
      error: "The layout engine did not load: offline",
    });
    expect(request).toHaveBeenCalledOnce();
    request.mockImplementation(async () => script());
    expect(await outcome(elk.layout(graph()))).toMatchObject({
      value: { x: 7 },
    });
    expect(request).toHaveBeenCalledTimes(2);
    // Another address each time.
    const [[one], [two]] = request.mock.calls as [[URL], [URL]];
    expect(one.href).not.toBe(two.href);
  });

  it("names a missing script in the words chunk-reload.ts knows", async () => {
    kinds = ["refused"];
    request.mockImplementation(async () => new Response("", { status: 404 }));
    const { elk } = await newPage();
    const { error } = await outcome(elk.layout(graph()));
    expect(error).toContain("its script is missing (404)");
    const { chunkReloadScript } = await import("~/lib/chunk-reload");
    expect(chunkReloadScript).toContain("its script is missing");
  });

  it("ends a download that stalls, not one that is slow", async () => {
    let piece: (() => void) | undefined;
    const body = () =>
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          piece = () => controller.enqueue(new Uint8Array([1]));
        },
      });
    kinds = ["refused"];
    request.mockImplementation(async () => new Response(body()));
    const { elk } = await newPage();
    const work = outcome(elk.layout(graph()));
    // 40 s of a trickle, then nothing.
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(8_000);
      piece?.();
    }
    const result = await work;
    expect(result).toMatchObject({
      error: "The layout engine did not load: its download stalled",
    });
    expect(result.seconds).toBeGreaterThanOrEqual(49);
    expect(result.seconds).toBeLessThanOrEqual(51);
  });

  it.each([
    ["breaks", 0],
    ["killed", 20],
  ] as const)(
    "lays out again when the worker %s in the middle",
    async (kind, seconds) => {
      kinds = [kind];
      const { elk } = await newPage();
      expect(await outcome(elk.layout(graph()))).toMatchObject({
        seconds,
        value: { x: 7 },
      });
      expect(workers[0]!.terminated).toBe(true);
      expect(workers).toHaveLength(2);
    },
  );

  it("stops after the second worker lost in one layout", async () => {
    kinds = ["breaks", "breaks", "good"];
    const { elk } = await newPage();
    expect(await outcome(elk.layout(graph()))).toMatchObject({
      error: "The layout engine did not load: out of memory",
    });
    expect(workers).toHaveLength(2);
  });

  it("passes ELK's own refusal of a graph on, without another worker", async () => {
    const { elk } = await newPage();
    expect(await outcome(elk.layout(graph("bad")))).toMatchObject({
      error: "no such port",
    });
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(false);
  });
});
