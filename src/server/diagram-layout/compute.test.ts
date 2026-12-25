import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Log from "~/server/log";
import type * as ComputeModule from "./compute";

const { launch, segments } = vi.hoisted(() => ({
  launch: vi.fn(),
  segments: { running: 0 },
}));
vi.mock("server-only", () => ({}));
vi.mock("puppeteer-core", () => ({ default: { launch } }));
vi.mock("~/server/render-load", () => ({
  videoSegmentsRunning: () => segments.running,
}));
vi.mock("~/features/diagram/layout-check", () => ({
  checkLayout: (layout: unknown) => ({ layout }),
}));
// The text widths are checked by their own tests (text-widths.test.ts).
vi.mock("~/features/diagram/text-widths", () => ({
  checkTextWidths: () => ({ widths: {} }),
  storedTextWidths: () => "widths",
}));
vi.mock("~/components/mermaid-diagram-carving", () => ({ VIEWER_TEXT: {} }));
vi.mock("~/features/diagram/mermaid-security", () => ({
  sanitizeMermaidSourceForRender: (chart: string) => chart,
}));
vi.mock("~/server/log", async (importOriginal) => ({
  ...(await importOriginal<typeof Log>()),
  logEvent: vi.fn(),
}));
vi.mock("./store", () => ({ currentLayoutVersion: () => "lv1" }));
vi.mock("node:fs/promises", () => ({
  mkdtemp: async () => "/tmp/gitdiagram-layout-test",
  rm: async () => undefined,
}));

/** Lets every promise and module load settle (setImmediate is real). */
async function settle() {
  for (let round = 0; round < 20; round++)
    await new Promise((resolve) => setImmediate(resolve));
}

/** Moves the clock on, letting work settle before and after. */
async function wait(ms: number) {
  await settle();
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

type Compute = typeof ComputeModule;

/** A Chromium whose pages lay out only when the test says. */
function fakeBrowser(options: { closeHangs?: boolean } = {}) {
  const pending: Array<(value: unknown) => void> = [];
  const pages: Array<{ close: ReturnType<typeof vi.fn> }> = [];
  const browser = {
    once: vi.fn(),
    close: vi.fn(async () => undefined),
    process: () => null,
    newPage: vi.fn(async () => {
      const page = {
        setDefaultTimeout: vi.fn(),
        on: vi.fn(),
        goto: vi.fn(async () => ({ ok: () => true, status: () => 200 })),
        waitForFunction: vi.fn(async () => undefined),
        evaluate: vi.fn(() => new Promise((resolve) => pending.push(resolve))),
        close: vi.fn(() =>
          options.closeHangs ? new Promise(() => undefined) : Promise.resolve(),
        ),
      };
      pages.push(page);
      return page;
    }),
  };
  return { browser, pending, pages };
}

let compute: Compute;

describe("computeDiagramLayout", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubEnv("VIDEO_RENDER_CHROME_PATH", "/usr/bin/chromium");
    segments.running = 0;
    launch.mockReset();
    compute = await import("./compute");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("turns a layout away at once while a film renders here", async () => {
    segments.running = 1;
    const result = compute.computeDiagramLayout("flowchart TD", "http://x");
    await expect(result).rejects.toMatchObject({
      name: "DiagramLayoutError",
      kind: "busy",
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it("gives up on a layout past its time, closes the page and frees the place", async () => {
    const fake = fakeBrowser();
    launch.mockResolvedValue(fake.browser);
    const result = compute
      .computeDiagramLayout("flowchart TD", "http://x")
      .catch((error: unknown) => error);
    await wait(45_000);
    expect(await result).toMatchObject({ kind: "refused" });
    expect(fake.pages[0]!.close).toHaveBeenCalled();
    // The place is free: the next layout runs and finishes.
    const next = compute.computeDiagramLayout("flowchart TD", "http://x");
    await settle();
    fake.pending.at(-1)!({ version: "lv1", layout: { nodes: [] } });
    await expect(next).resolves.toEqual({
      layout: { nodes: [] },
      text: "widths",
    });
  });

  it("restarts a Chromium whose page will not close", async () => {
    const stuck = fakeBrowser({ closeHangs: true });
    const fresh = fakeBrowser();
    launch.mockResolvedValueOnce(stuck.browser);
    launch.mockResolvedValueOnce(fresh.browser);
    const result = compute
      .computeDiagramLayout("flowchart TD", "http://x")
      .catch((error: unknown) => error);
    await wait(45_000);
    await wait(5_000);
    expect(await result).toMatchObject({ kind: "refused" });
    expect(stuck.browser.close).toHaveBeenCalled();
    const next = compute.computeDiagramLayout("flowchart TD", "http://x");
    await settle();
    expect(launch).toHaveBeenCalledTimes(2);
    fresh.pending.at(-1)!({ version: "lv1", layout: { nodes: [] } });
    await expect(next).resolves.toEqual({
      layout: { nodes: [] },
      text: "widths",
    });
  });

  it("answers busy at once past a short queue", async () => {
    const fake = fakeBrowser();
    launch.mockResolvedValue(fake.browser);
    const started = Array.from({ length: 6 }, () =>
      compute
        .computeDiagramLayout("flowchart TD", "http://x")
        .catch((error: unknown) => error),
    );
    await settle();
    // Three laying out, three waiting: the seventh is turned away.
    await expect(
      compute.computeDiagramLayout("flowchart TD", "http://x"),
    ).rejects.toMatchObject({ kind: "busy" });
    expect(fake.pages).toHaveLength(3);
    for (let round = 0; round < 2; round++) {
      for (const resolve of fake.pending.splice(0))
        resolve({ version: "lv1", layout: { nodes: [] } });
      await settle();
    }
    expect(await Promise.all(started)).toEqual(
      Array.from({ length: 6 }, () => ({
        layout: { nodes: [] },
        text: "widths",
      })),
    );
  });
});
