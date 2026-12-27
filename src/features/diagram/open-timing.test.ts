import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as OpenTiming from "./open-timing";

let timing: typeof OpenTiming;
let now = 0;
const NONE = { asked_ms: null, first_content_ms: null, picture_ms: null };

function openedOn(path: string, activationStart = 0) {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([
    { name: `https://gitdiagram.com${path}`, activationStart },
  ] as unknown as PerformanceEntryList);
}
function show(moment: "content" | "picture", at: number) {
  now = at;
  timing.noteOnScreen(moment);
  vi.runOnlyPendingTimers();
}
const run = () => ({
  repository: "acme/demo",
  startedAt: performance.timeOrigin + 900,
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (go: () => void) => setTimeout(go, 0));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.resetModules();
  timing = await import("./open-timing");
  openedOn("/acme/demo");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("withOpenTimings", () => {
  it("reports at once when the picture was there before the run was saved", () => {
    show("content", 2100);
    vi.runAllTimers();
    show("content", 2600);
    show("picture", 6000);
    vi.runAllTimers();
    now = 7000;
    const report = vi.fn();
    timing.withOpenTimings(run(), report);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      asked_ms: 900,
      first_content_ms: 2100,
      picture_ms: 6000,
    });
  });

  it("waits for a picture still being drawn, but not for ever", () => {
    const report = vi.fn();
    timing.withOpenTimings(run(), report);
    expect(report).not.toHaveBeenCalled();
    now = 6500;
    timing.noteOnScreen("picture");
    vi.advanceTimersByTime(20);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      asked_ms: 900,
      first_content_ms: 6500,
      picture_ms: 6500,
    });
    vi.advanceTimersByTime(10_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(report).toHaveBeenCalledOnce();
  });

  it("is sent without the picture's time when the visitor leaves first", () => {
    const report = vi.fn();
    timing.withOpenTimings(run(), report);
    window.dispatchEvent(new Event("pagehide"));
    expect(report).toHaveBeenCalledExactlyOnceWith({
      ...NONE,
      asked_ms: 900,
    });
  });

  it("counts from when a prepared page was shown", () => {
    openedOn("/Acme/demo/", 500);
    show("picture", 3000);
    vi.runAllTimers();
    const report = vi.fn();
    timing.withOpenTimings(run(), report);
    expect(report).toHaveBeenCalledWith({
      asked_ms: 400,
      first_content_ms: 2500,
      picture_ms: 2500,
    });
  });

  it("says nothing for a page reached from another, or left in the background", () => {
    const report = vi.fn();
    openedOn("/");
    timing.withOpenTimings(run(), report);
    openedOn("/acme/demo");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    timing.withOpenTimings(run(), report);
    expect(report.mock.calls).toEqual([[NONE], [NONE]]);
  });
});
