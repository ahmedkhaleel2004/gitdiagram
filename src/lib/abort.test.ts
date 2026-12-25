import { describe, expect, it } from "vitest";
import { untilAborted } from "./abort";

describe("untilAborted", () => {
  it("rejects a pending promise when its signal aborts", async () => {
    const controller = new AbortController();
    const waiting = untilAborted(
      new Promise(() => undefined),
      controller.signal,
    );
    controller.abort(new Error("gone"));
    await expect(waiting).rejects.toThrow("gone");
    await expect(untilAborted(Promise.resolve(1), undefined)).resolves.toBe(1);
  });
});
