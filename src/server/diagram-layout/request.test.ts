import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Log from "~/server/log";

const { upstashEval, upstashCommand, logEvent } = vi.hoisted(() => ({
  upstashEval: vi.fn(),
  upstashCommand: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/upstash", () => ({ upstashEval, upstashCommand }));
vi.mock("~/server/log", async (importOriginal) => ({
  ...(await importOriginal<typeof Log>()),
  logEvent,
}));
vi.mock("~/server/cloudflare-context", () => ({
  cloudflareContext: () => undefined,
}));
vi.mock("./store", () => ({
  currentLayoutVersion: () => "lv1",
  layoutsStoredLocally: () => false,
}));

import { requestDiagramLayout } from "./request";

const fetchMock = vi.fn<typeof fetch>();
let hashes = 0;
/** A fresh diagram hash per test: the isolate's marks outlive a test. */
const nextHash = () => (++hashes).toString(16).padStart(32, "0");
const events = () => logEvent.mock.calls.map((call) => call[1]);

describe("requestDiagramLayout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DIAGRAM_LAYOUT_ASK", "");
    fetchMock.mockReset();
    upstashEval.mockResolvedValue(1);
    upstashCommand.mockResolvedValue(1);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("marks each diagram by its hash, so a regenerated diagram is asked for at once", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ ok: true, status: "laid out" }),
    );
    const first = nextHash();
    expect(await requestDiagramLayout("Acme", "Demo", first, "miss")).toBe(
      "asked",
    );
    expect(upstashEval.mock.calls[0]![0].keys).toEqual([
      `diagram-layout:pending:v2:lv1:acme/demo:${first}`,
      expect.stringMatching(/^diagram-layout:asks:v1:\d+$/),
    ]);
    // The same diagram again: this isolate knows, Redis is not asked.
    expect(await requestDiagramLayout("acme", "demo", first, "miss")).toBe(
      "pending",
    );
    expect(upstashEval).toHaveBeenCalledTimes(1);
    // A new diagram of the same repository is its own ask.
    expect(
      await requestDiagramLayout("acme", "demo", nextHash(), "new diagram"),
    ).toBe("asked");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(upstashCommand).not.toHaveBeenCalled();
  });

  it("marks nothing when Redis fails, and skips the ask", async () => {
    upstashEval.mockRejectedValueOnce(new Error("redis down"));
    const hash = nextHash();
    expect(await requestDiagramLayout("acme", "demo", hash, "miss")).toBe(
      "skipped",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events()).toContain("diagram_layout.ask_skipped");
    // Nothing was marked here: the next visit asks Redis again.
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    expect(await requestDiagramLayout("acme", "demo", hash, "miss")).toBe(
      "asked",
    );
  });

  it("skips (and logs) an ask over the minute's budget", async () => {
    upstashEval.mockResolvedValueOnce(-1);
    expect(await requestDiagramLayout("acme", "demo", nextHash(), "miss")).toBe(
      "over budget",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events()).toContain("diagram_layout.ask_over_budget");
  });

  it("leaves an ask another server made alone", async () => {
    upstashEval.mockResolvedValueOnce(0);
    expect(await requestDiagramLayout("acme", "demo", nextHash(), "miss")).toBe(
      "pending",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([409, 500, 503, 401])(
    "gives the mark back (to a minute) after a passing failure (%i)",
    async (status) => {
      fetchMock.mockResolvedValueOnce(Response.json({ ok: false }, { status }));
      const hash = nextHash();
      expect(await requestDiagramLayout("acme", "demo", hash, "miss")).toBe(
        "failed",
      );
      expect(upstashCommand).toHaveBeenCalledWith([
        "EXPIRE",
        `diagram-layout:pending:v2:lv1:acme/demo:${hash}`,
        60,
      ]);
      // This isolate asks again (Redis decides).
      fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
      expect(await requestDiagramLayout("acme", "demo", hash, "miss")).toBe(
        "asked",
      );
      expect(upstashEval).toHaveBeenCalledTimes(2);
    },
  );

  it("gives the mark back when the ask itself fails", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timed out"));
    expect(await requestDiagramLayout("acme", "demo", nextHash(), "miss")).toBe(
      "failed",
    );
    expect(upstashCommand).toHaveBeenCalledTimes(1);
    expect(events()).toContain("diagram_layout.ask_failed");
  });

  it.each([404, 422])(
    "keeps the mark when the answer settles it (%i)",
    async (status) => {
      fetchMock.mockResolvedValueOnce(Response.json({ ok: false }, { status }));
      expect(
        await requestDiagramLayout("acme", "demo", nextHash(), "miss"),
      ).toBe("asked");
      expect(upstashCommand).not.toHaveBeenCalled();
    },
  );

  it("never asks where asking is off", async () => {
    vi.stubEnv("DIAGRAM_LAYOUT_ASK", "off");
    expect(await requestDiagramLayout("acme", "demo", nextHash(), "miss")).toBe(
      "off",
    );
    expect(upstashEval).not.toHaveBeenCalled();
  });
});
