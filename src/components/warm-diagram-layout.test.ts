import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  computeCarvedLayout: vi.fn(),
  createSharedMeasure: vi.fn(),
}));
vi.mock("~/features/diagram/compute-layout", () => ({
  computeCarvedLayout: mocks.computeCarvedLayout,
}));
vi.mock("~/components/e6/carved-diagram", () => ({
  createSharedMeasure: mocks.createSharedMeasure,
}));

// The browser's idle moments, given one by one.
let idle: (() => void)[] = [];
/** Lets the rest between pieces pass, then gives one idle moment. */
async function idleMoment() {
  await vi.advanceTimersByTimeAsync(100);
  const run = idle.shift();
  run?.();
  await vi.advanceTimersByTimeAsync(0);
  return Boolean(run);
}
const layouts = () => mocks.computeCarvedLayout.mock.calls.length;

// What is left to do is kept for the page: each test is a new page.
async function newPage() {
  vi.resetModules();
  const { warmDiagramLayout } = await import("./warm-diagram-layout");
  const { realLayout } = await import("./real-layout");
  return { warmDiagramLayout, realLayout };
}

describe("warmDiagramLayout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    idle = [];
    mocks.computeCarvedLayout.mockResolvedValue({ layout: { nodes: [] } });
    mocks.createSharedMeasure.mockResolvedValue(() => 1);
    vi.stubGlobal("requestIdleCallback", (run: () => void) => idle.push(run));
    vi.stubGlobal("cancelIdleCallback", (handle: number) => {
      idle.splice(handle - 1, 1);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("runs each piece once a page, one idle moment each", async () => {
    const { warmDiagramLayout } = await newPage();
    warmDiagramLayout();
    expect(layouts()).toBe(0);
    for (const done of [1, 2, 3]) {
      expect(await idleMoment()).toBe(true);
      expect(layouts()).toBe(done);
    }
    expect(mocks.createSharedMeasure).not.toHaveBeenCalled();
    await idleMoment();
    expect(mocks.createSharedMeasure).toHaveBeenCalledOnce();
    await idleMoment();
    expect(await idleMoment()).toBe(false);

    // A second run on the page finds nothing left.
    warmDiagramLayout();
    await idleMoment();
    expect(layouts()).toBe(3);
    expect(mocks.createSharedMeasure).toHaveBeenCalledOnce();
  });

  it("leaves the page alone while the visitor touches it", async () => {
    const { warmDiagramLayout } = await newPage();
    warmDiagramLayout();
    await vi.advanceTimersByTimeAsync(100);
    window.dispatchEvent(new Event("touchmove"));
    await idleMoment();
    expect(layouts()).toBe(0);
    await vi.advanceTimersByTimeAsync(400);
    await idleMoment();
    expect(layouts()).toBe(1);
  });

  it("stops with a stopped run, and carries on with the next one", async () => {
    const { warmDiagramLayout } = await newPage();
    const stop = warmDiagramLayout();
    await idleMoment();
    stop();
    expect(await idleMoment()).toBe(false);
    expect(layouts()).toBe(1);
    warmDiagramLayout();
    await idleMoment();
    expect(layouts()).toBe(2);
    expect(mocks.computeCarvedLayout.mock.calls[1]![0]).not.toBe(
      mocks.computeCarvedLayout.mock.calls[0]![0],
    );
  });

  it("starts nothing beside a piece of the last run still under way", async () => {
    const { warmDiagramLayout } = await newPage();
    let finish = (_: unknown) => {};
    mocks.computeCarvedLayout.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const stop = warmDiagramLayout();
    await idleMoment();
    stop();
    warmDiagramLayout();
    expect(await idleMoment()).toBe(false);
    finish({ layout: { nodes: [] } });
    await idleMoment();
    expect(layouts()).toBe(2);
  });

  it("gives way to the real diagram for good", async () => {
    const { warmDiagramLayout, realLayout } = await newPage();
    warmDiagramLayout();
    await idleMoment();
    const [, options] = mocks.computeCarvedLayout.mock.calls[0] as [
      string,
      { cancelled: () => boolean },
    ];
    expect(options.cancelled()).toBe(false);
    realLayout.begun = true;
    // One that has not begun to lay out yet does not begin.
    expect(options.cancelled()).toBe(true);
    await idleMoment();
    warmDiagramLayout();
    await idleMoment();
    expect(layouts()).toBe(1);
  });

  it("logs a failure and leaves the rest", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { warmDiagramLayout } = await newPage();
    const reason = new Error("no layout");
    mocks.computeCarvedLayout.mockRejectedValueOnce(reason);
    warmDiagramLayout();
    await idleMoment();
    await idleMoment();
    expect(layouts()).toBe(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[gitdiagram] Could not warm the diagram layout up:",
      reason,
    );
  });

  it("rests between pieces in a browser without idle callbacks", async () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    const { warmDiagramLayout } = await newPage();
    warmDiagramLayout();
    await vi.advanceTimersByTimeAsync(100);
    expect(layouts()).toBe(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(layouts()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(layouts()).toBe(2);
  });

  it("lays out diagrams Mermaid can read, with every shape the compiler writes", async () => {
    const { warmDiagramLayout } = await newPage();
    warmDiagramLayout();
    for (let piece = 0; piece < 3; piece++) await idleMoment();
    vi.useRealTimers();
    const { default: mermaid } = await import("mermaid");
    const charts = mocks.computeCarvedLayout.mock.calls.map(
      ([chart]) => chart as string,
    );
    for (const chart of charts)
      await expect(mermaid.parse(chart)).resolves.toMatchObject({
        diagramType: "flowchart-v2",
      });
    for (const shape of ['["', '[("', '(("', '{{"', "-->|", "-.->|", "-.-> "])
      expect(charts.join("")).toContain(shape);
  });
});
