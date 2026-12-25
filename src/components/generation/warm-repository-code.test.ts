import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isPlaceholderRepo } from "~/lib/placeholder-repo";
import { warmRepositoryCode } from "./warm-repository-code";

function withConnection(connection: object | undefined) {
  Object.defineProperty(navigator, "connection", {
    configurable: true,
    value: connection,
  });
}

describe("warmRepositoryCode", () => {
  const prefetchPage = vi.fn();
  /** What the browser would run once idle. */
  let idle: Array<() => void>;

  beforeEach(() => {
    prefetchPage.mockClear();
    idle = [];
    vi.stubGlobal("requestIdleCallback", (run: () => void) => idle.push(run));
    vi.stubGlobal("cancelIdleCallback", (id: number) => {
      idle[id - 1] = () => undefined;
    });
  });

  afterEach(() => {
    withConnection(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const whenIdle = () => idle.forEach((run) => run());

  it.each([
    [{ saveData: true, effectiveType: "4g" }],
    [{ effectiveType: "3g" }],
    [{ effectiveType: "2g" }],
    [{ effectiveType: "slow-2g" }],
  ])("stays off for %j", (connection) => {
    withConnection(connection);
    warmRepositoryCode(prefetchPage);
    window.dispatchEvent(new Event("load"));
    whenIdle();
    expect(prefetchPage).not.toHaveBeenCalled();
  });

  it.each([[{ effectiveType: "4g" }], [undefined]])(
    "fetches the page with no repository in it, once and only when idle, on %j",
    (connection) => {
      withConnection(connection);
      warmRepositoryCode(prefetchPage);
      expect(prefetchPage).not.toHaveBeenCalled();
      whenIdle();
      expect(prefetchPage).toHaveBeenCalledOnce();
      const [, owner, repo] = prefetchPage.mock.calls[0]![0].split("/");
      expect(isPlaceholderRepo(owner, repo)).toBe(true);
    },
  );

  it("waits for the page to load", () => {
    vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    warmRepositoryCode(prefetchPage);
    expect(idle).toHaveLength(0);
    window.dispatchEvent(new Event("load"));
    whenIdle();
    expect(prefetchPage).toHaveBeenCalledOnce();
  });

  it("fetches nothing for a visitor who has already left", () => {
    warmRepositoryCode(prefetchPage)();
    whenIdle();
    expect(prefetchPage).not.toHaveBeenCalled();
  });
});
