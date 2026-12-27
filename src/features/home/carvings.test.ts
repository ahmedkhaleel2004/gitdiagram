import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Measure } from "~/components/e6/carved-geometry";
import type { CarvedLayout } from "~/features/diagram/carved-layout";

import { carveBest, measureFrom } from "./carve";
import type { CarveAnswer, CarveRequest } from "./carve.worker";
import {
  carvingNow,
  readyCarving,
  startCarver,
  type Carved,
  type Slab,
} from "./carvings";

// Six parts of each example: enough to carve, and quick.
vi.mock("./layouts", async (original) => {
  const { HOME_LAYOUTS } = await original<{
    HOME_LAYOUTS: Record<string, CarvedLayout>;
  }>();
  const few = Object.entries(HOME_LAYOUTS).map(([path, layout]) => {
    const nodes = layout.nodes.slice(0, 6);
    const kept = new Set(nodes.map(({ id }) => id));
    const edges = layout.edges.filter(
      ({ from, to }) => kept.has(from) && kept.has(to),
    );
    const named = new Set(edges.map(({ id }) => id));
    const labels = layout.labels.filter(({ id }) => named.has(id));
    return [path, { ...layout, nodes, edges, labels }];
  });
  return { HOME_LAYOUTS: Object.fromEntries(few) };
});

const measure: Measure = (text) => text.length * 6.5;
const FASTAPI = "/fastapi/fastapi";
const FLASK = "/pallets/flask";

/** A slab no other test has used: carvings are kept by slab. */
let width = 1200;
const newSlab = (): Slab => ({
  area: { left: 704, right: (width += 10), top: 46, bottom: 690 },
  stacked: false,
});

class FakeWorker {
  static last: FakeWorker | null = null;
  onmessage: ((event: { data: CarveAnswer }) => void) | null = null;
  onerror: ((event: Partial<ErrorEvent>) => void) | null = null;
  asked: CarveRequest[] = [];
  terminate = vi.fn();
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(request: CarveRequest) {
    this.asked.push(structuredClone(request));
  }
  ready() {
    this.onmessage!({ data: { ready: true } });
  }
  breaks() {
    this.onerror!({ preventDefault: () => undefined, message: "" });
  }
  /** Answers what it was asked last. */
  answer() {
    const { job, widths, size } = this.asked.at(-1)!;
    const carving = carveBest(job, measureFrom(widths, size));
    this.onmessage!({ data: structuredClone({ carving }) });
  }
}

let carved: Carved[];
const onCarved = (made: Carved) => void carved.push(made);
const paths = () => carved.map(({ path }) => path);
const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

beforeEach(() => {
  carved = [];
  warn.mockClear();
  FakeWorker.last = null;
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

/** The worker, once the first example is made and it is asked for. */
const started = () =>
  vi.waitFor(() => {
    expect(FakeWorker.last).not.toBeNull();
    return FakeWorker.last!;
  }, 4_000);

/** A carver whose worker is up and has nothing to do. */
async function ready() {
  const carver = startCarver(onCarved);
  carver.want([FASTAPI, FLASK], newSlab(), measure);
  const worker = await started();
  worker.ready();
  worker.answer();
  carved = [];
  worker.asked = [];
  return { carver, worker };
}

describe("the home page's carver", () => {
  it("carves the first example on the page, then starts the worker", async () => {
    const carver = startCarver(onCarved);
    carver.want([FASTAPI, FLASK], newSlab(), measure);
    expect(FakeWorker.last).toBeNull();
    const worker = await started();
    expect(paths()).toEqual([FASTAPI]);
    // The one made ahead waits for it.
    expect(worker.asked).toHaveLength(0);
    worker.ready();
    worker.answer();
    expect(paths()).toEqual([FASTAPI, FLASK]);
    carver.stop();
  });

  it("carves an example clicked before the worker is up on the page", async () => {
    const slab = newSlab();
    const carver = startCarver(onCarved);
    carver.want([FASTAPI, FLASK], slab, measure);
    await started();
    carver.want([FLASK, FASTAPI], slab, measure);
    await vi.waitFor(() => expect(paths()).toEqual([FASTAPI, FLASK]), 4_000);
    expect(FakeWorker.last!.asked).toHaveLength(0);
    carver.stop();
  });

  it("carves in the worker once it is up, the example looked at first", async () => {
    const { carver, worker } = await ready();
    const slab = newSlab();
    carver.want([FASTAPI, FLASK], slab, measure);
    expect(worker.asked).toHaveLength(1);
    worker.answer();
    worker.answer();
    expect(paths()).toEqual([FASTAPI, FLASK]);
    expect(readyCarving(FLASK, slab)).toBe(carved[1]);
    // Made already: nothing to ask again.
    carver.want([FLASK, FASTAPI], slab, measure);
    expect(worker.asked).toHaveLength(2);
    carver.stop();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("skips the sizes a resize has left behind, and ends on the last", async () => {
    const { carver, worker } = await ready();
    const sizes = Array.from({ length: 10 }, newSlab);
    for (const slab of sizes) carver.want([FASTAPI, FLASK], slab, measure);
    worker.answer();
    worker.answer();
    expect(worker.asked.slice(0, 2).map(({ job }) => job.area)).toEqual([
      sizes[0]!.area,
      sizes[9]!.area,
    ]);
    expect(readyCarving(FASTAPI, sizes[9]!)).toBe(carved[1]);
    carver.stop();
  });

  it("puts a clicked example before the ones made ahead", async () => {
    const { carver, worker } = await ready();
    const slab = newSlab();
    carver.want([FASTAPI, "/monkeytypegame/monkeytype", FLASK], slab, measure);
    carver.want([FLASK, FASTAPI], slab, measure);
    worker.answer();
    worker.answer();
    expect(paths()).toEqual([FASTAPI, FLASK]);
    carver.stop();
  });

  /** How each fails: before the carver starts, or once it was asked. */
  const failures: {
    name: string;
    before?: () => void;
    after?: () => Promise<void>;
  }[] = [
    { name: "is blocked", before: () => vi.stubGlobal("Worker", undefined) },
    { name: "does not start", after: async () => (await started()).breaks() },
    {
      name: "fails on a carving",
      after: async () => {
        const worker = await started();
        worker.ready();
        worker.onmessage!({ data: { error: "no width" } });
      },
    },
  ];
  it.each(failures)(
    "says so and carves on the page when the worker $name",
    async ({ before, after }) => {
      before?.();
      const carver = startCarver(onCarved);
      carver.want([FASTAPI, FLASK], newSlab(), measure);
      await after?.();
      await vi.waitFor(() => expect(paths()).toEqual([FASTAPI, FLASK]), 4_000);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(carved[0]!.carving.geometry.tiles.length).toBeGreaterThan(0);
      carver.stop();
    },
  );

  describe("when the worker goes quiet", () => {
    afterEach(() => vi.useRealTimers());

    it("carves what it never answered on the page, and ignores it later", async () => {
      const { carver, worker } = await ready();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const slab = newSlab();
      carver.want([FASTAPI, FLASK], slab, measure);
      expect(worker.asked).toHaveLength(1);
      vi.advanceTimersByTime(2_900);
      expect(warn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      vi.useRealTimers();
      await vi.waitFor(() => expect(paths()).toEqual([FASTAPI, FLASK]), 4_000);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(worker.terminate).toHaveBeenCalledTimes(1);
      // The answer comes after all.
      worker.answer();
      worker.ready();
      carver.want([FASTAPI, FLASK], newSlab(), measure);
      await vi.waitFor(() => expect(carved).toHaveLength(4), 4_000);
      expect(paths()).toEqual([FASTAPI, FLASK, FASTAPI, FLASK]);
      expect(worker.asked).toHaveLength(1);
      expect(warn).toHaveBeenCalledTimes(1);
      carver.stop();
    });

    it("goes on by itself when it dies between two jobs", async () => {
      const { carver, worker } = await ready();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      carver.want([FASTAPI], newSlab(), measure);
      worker.answer();
      // An answered job leaves no deadline behind.
      vi.advanceTimersByTime(60_000);
      expect(warn).not.toHaveBeenCalled();
      // Dead now, without a word: the system took it.
      carver.want([FLASK], newSlab(), measure);
      vi.advanceTimersByTime(3_100);
      vi.useRealTimers();
      await vi.waitFor(() => expect(paths()).toEqual([FASTAPI, FLASK]), 4_000);
      expect(warn).toHaveBeenCalledTimes(1);
      carver.stop();
    });

    it("makes the rest itself when it never starts", async () => {
      const carver = startCarver(onCarved);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      carver.want([FASTAPI, FLASK], newSlab(), measure);
      await vi.advanceTimersByTimeAsync(100);
      expect(paths()).toEqual([FASTAPI]);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(warn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(paths()).toEqual([FASTAPI, FLASK]);
      expect(warn).toHaveBeenCalledTimes(1);
      carver.stop();
    });
  });

  it("logs an example it can't carve and goes on to the next", async () => {
    vi.stubGlobal("Worker", undefined);
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const slab = newSlab();
    let broken = true;
    const failing: Measure = (text, kind) => {
      if (broken) {
        broken = false;
        throw new RangeError("Out of memory");
      }
      return measure(text, kind);
    };
    const carver = startCarver(onCarved);
    carver.want([FASTAPI, FLASK], slab, failing);
    await vi.waitFor(() => expect(paths()).toEqual([FLASK]), 4_000);
    expect(error).toHaveBeenCalledTimes(1);
    // Not kept as an empty carving: it is tried again when next looked at.
    expect(readyCarving(FASTAPI, slab)).toBeUndefined();
    broken = true;
    expect(carvingNow(FASTAPI, slab, failing)).toBeNull();
    expect(carvingNow(FASTAPI, slab, failing)).not.toBeNull();
    error.mockRestore();
    carver.stop();
  });

  it("passes over an example it can't measure for the worker", async () => {
    const { carver, worker } = await ready();
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    let broken = true;
    const failing: Measure = (text, kind) => {
      if (broken) {
        broken = false;
        throw new RangeError("Out of memory");
      }
      return measure(text, kind);
    };
    carver.want([FASTAPI, FLASK], newSlab(), failing);
    worker.answer();
    expect(paths()).toEqual([FLASK]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    error.mockRestore();
    carver.stop();
  });

  it("stops carving on the page once the visitor leaves it", async () => {
    vi.stubGlobal("Worker", undefined);
    const carver = startCarver(onCarved);
    carver.want([FASTAPI, FLASK], newSlab(), measure);
    carver.stop();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(paths()).not.toContain(FLASK);
  });
});
