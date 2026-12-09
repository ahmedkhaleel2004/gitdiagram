import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { warmDiagramRenderer } from "./warm-diagram-renderer";

function withConnection(connection: object | undefined) {
  Object.defineProperty(navigator, "connection", {
    configurable: true,
    value: connection,
  });
}

describe("warmDiagramRenderer", () => {
  const idle = vi.fn(() => 1);
  const listen = vi.fn();

  beforeEach(() => {
    idle.mockClear();
    listen.mockClear();
    vi.stubGlobal("requestIdleCallback", idle);
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.spyOn(window, "addEventListener").mockImplementation(listen);
  });

  afterEach(() => {
    withConnection(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Whether the warm-up was scheduled (now, or once the page loads). */
  const scheduled = () =>
    idle.mock.calls.length > 0 ||
    listen.mock.calls.some(([type]) => type === "load");

  it.each([
    [{ saveData: true, effectiveType: "4g" }],
    [{ effectiveType: "3g" }],
    [{ effectiveType: "2g" }],
    [{ effectiveType: "slow-2g" }],
  ])("stays off for %j", (connection) => {
    withConnection(connection);
    warmDiagramRenderer()();
    expect(scheduled()).toBe(false);
  });

  it.each([[{ effectiveType: "4g" }], [undefined]])(
    "warms up on %j",
    (connection) => {
      withConnection(connection);
      warmDiagramRenderer()();
      expect(scheduled()).toBe(true);
    },
  );
});
