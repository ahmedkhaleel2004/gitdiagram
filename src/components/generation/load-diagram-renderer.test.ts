import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadDiagramRenderer,
  warmDiagramEngine,
} from "./load-diagram-renderer";

const engine = vi.hoisted(() => ({
  startElkWorker: vi.fn(),
  loadMermaid: vi.fn(),
  loadLayoutFont: vi.fn(),
}));
vi.mock("~/features/diagram/elk-in-worker", () => ({
  startElkWorker: engine.startElkWorker,
}));
vi.mock("~/features/diagram/compute-layout", () => ({
  loadMermaid: engine.loadMermaid,
  loadLayoutFont: engine.loadLayoutFont,
}));
const stopWarmUp = vi.hoisted(() => vi.fn());
const warmDiagramLayout = vi.hoisted(() => vi.fn(() => stopWarmUp));
vi.mock("~/components/mermaid-diagram", () => ({ default: "viewer" }));
vi.mock("~/components/warm-diagram-layout", () => ({ warmDiagramLayout }));
vi.mock(
  "mermaid/dist/chunks/mermaid.core/flowDiagram-JAYNFW54.mjs",
  () => ({}),
);
vi.mock("mermaid/dist/chunks/mermaid.core/elk-O5DQBFGD.mjs", () => ({}));

const mermaidDist = path.join(process.cwd(), "node_modules/mermaid/dist");

describe("loadDiagramRenderer", () => {
  it("fetches ahead the very files Mermaid loads for a flowchart and ELK", () => {
    const source = readFileSync(
      path.join(__dirname, "load-diagram-renderer.ts"),
      "utf8",
    );
    const asked = [
      ...source.matchAll(
        /import\("mermaid\/dist\/chunks\/mermaid\.core\/([^"]+)"\)/g,
      ),
    ].map((match) => match[1]!);
    const flowchart = asked.find((name) => name.startsWith("flowDiagram-"));
    const elk = asked.find((name) => name.startsWith("elk-"));
    expect(asked).toHaveLength(2);
    // Mermaid's entry imports the flowchart; its layout registry, ELK. A
    // Mermaid upgrade renames both: copy the new names from these files.
    const entry = readFileSync(
      path.join(mermaidDist, "mermaid.core.mjs"),
      "utf8",
    );
    expect(entry).toContain(`import("./chunks/mermaid.core/${flowchart}")`);
    const chunks = path.join(mermaidDist, "chunks/mermaid.core");
    const loadsElk = readdirSync(chunks)
      .filter((name) => name.endsWith(".mjs"))
      .some((name) =>
        readFileSync(path.join(chunks, name), "utf8").includes(
          `import("./${elk}")`,
        ),
      );
    expect(loadsElk).toBe(true);
  });
});

describe("when the layout engine is fetched", () => {
  let visit = 0;
  let path = "";
  let answer: (response: Response) => void = () => {};
  const request = vi.fn(
    () => new Promise<Response>((resolve) => (answer = resolve)),
  );
  const saveData = (on: boolean | undefined) =>
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: on === undefined ? undefined : { saveData: on },
    });
  /** Long enough for anything already started to have shown itself. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const miss = () =>
    answer(Response.json({ reason: "not laid out yet" }, { status: 404 }));

  beforeEach(() => {
    vi.clearAllMocks();
    engine.startElkWorker.mockReset();
    engine.loadMermaid.mockReset().mockResolvedValue({});
    engine.loadLayoutFont.mockReset().mockResolvedValue(true);
    vi.stubGlobal("fetch", request);
    // One address per test: a layout is asked for once per page visit.
    path = `/api/diagram-layout/owner/repo-${++visit}?v=1&h=abc`;
  });

  afterEach(() => {
    saveData(undefined);
    vi.unstubAllGlobals();
  });

  it("asks for nothing when the page came with its drawing", async () => {
    await loadDiagramRenderer(path, true);
    await settle();
    expect(request).not.toHaveBeenCalled();
    expect(engine.startElkWorker).not.toHaveBeenCalled();
    expect(engine.loadMermaid).not.toHaveBeenCalled();
  });

  it.each([undefined, false])(
    "starts with the stored layout's request, not after it (saveData: %s)",
    async (setting) => {
      saveData(setting);
      await loadDiagramRenderer(path);
      // The request is still unanswered.
      await vi.waitFor(() => expect(engine.loadMermaid).toHaveBeenCalled());
      expect(engine.startElkWorker).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledExactlyOnceWith(path, expect.anything());
      miss();
      await settle();
      expect(engine.loadMermaid).toHaveBeenCalledOnce();
    },
  );

  it("waits for the miss with Data Saver on", async () => {
    saveData(true);
    await loadDiagramRenderer(path);
    await settle();
    expect(request).toHaveBeenCalledOnce();
    expect(engine.startElkWorker).not.toHaveBeenCalled();
    expect(engine.loadMermaid).not.toHaveBeenCalled();
    miss();
    await vi.waitFor(() => expect(engine.loadMermaid).toHaveBeenCalledOnce());
    expect(engine.startElkWorker).toHaveBeenCalledOnce();
  });

  it("never fetches the engine for a hit with Data Saver on", async () => {
    saveData(true);
    await loadDiagramRenderer(path);
    answer(Response.json({ version: "1", chartHash: "abc", layout: {} }));
    await settle();
    expect(engine.startElkWorker).not.toHaveBeenCalled();
    expect(engine.loadMermaid).not.toHaveBeenCalled();
  });

  it("leaves a failed engine to the viewer, which still opens", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      engine.startElkWorker.mockImplementation(() => {
        throw new Error("no workers here");
      });
      engine.loadMermaid.mockRejectedValue(new Error("chunk failed"));
      await expect(loadDiagramRenderer(path)).resolves.toMatchObject({
        default: "viewer",
      });
      await vi.waitFor(() => expect(engine.loadMermaid).toHaveBeenCalled());
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("warmDiagramEngine", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const device = (name: "connection" | "deviceMemory", value: unknown) =>
    Object.defineProperty(navigator, name, { configurable: true, value });
  const warn = vi.spyOn(console, "warn");

  beforeEach(() => {
    vi.clearAllMocks();
    warn.mockImplementation(() => {});
    engine.startElkWorker.mockReset();
    engine.loadMermaid.mockReset().mockResolvedValue({});
    engine.loadLayoutFont.mockReset().mockResolvedValue(true);
  });
  afterEach(() => {
    device("connection", undefined);
    device("deviceMemory", undefined);
  });

  it("warms up once the engine is here, until told to stop", async () => {
    let arrive = (_: unknown) => {};
    engine.loadMermaid.mockReturnValue(
      new Promise((resolve) => (arrive = resolve)),
    );
    const stop = warmDiagramEngine();
    await settle();
    expect(warmDiagramLayout).not.toHaveBeenCalled();
    arrive({});
    await vi.waitFor(() => expect(warmDiagramLayout).toHaveBeenCalledOnce());
    expect(stopWarmUp).not.toHaveBeenCalled();
    stop();
    expect(stopWarmUp).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does nothing if the run is over before the engine came", async () => {
    warmDiagramEngine()();
    await settle();
    expect(warmDiagramLayout).not.toHaveBeenCalled();
  });

  it.each([
    ["Data Saver is on", "connection", { saveData: true }],
    ["the device has very little memory", "deviceMemory", 1],
  ] as const)("fetches and runs nothing when %s", async (_, name, value) => {
    device(name, value);
    warmDiagramEngine();
    await settle();
    expect(engine.startElkWorker).not.toHaveBeenCalled();
    expect(engine.loadMermaid).not.toHaveBeenCalled();
    expect(warmDiagramLayout).not.toHaveBeenCalled();
  });

  it("says so and runs nothing when a part of the engine did not come", async () => {
    engine.loadMermaid.mockRejectedValue(new Error("chunk failed"));
    warmDiagramEngine();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(warn.mock.calls[0]![0]).toContain("did not load ahead");
    expect(warmDiagramLayout).not.toHaveBeenCalled();
  });
});
