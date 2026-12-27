import { describe, expect, it, vi } from "vitest";
import {
  numberOption,
  parseLog,
  readProgress,
  runPaced,
  type LogLine,
} from "../../../scripts/page-depth/run-log";
import { lastMessage } from "../../../scripts/page-depth/stream-end";

const line = (changes: Partial<LogLine>): LogLine => ({
  repo: "a/b",
  outcome: "done",
  usd: 0.01,
  ms: 1,
  at: "",
  version: "1",
  ...changes,
});

describe("the log of a back-fill", () => {
  it("settles what is done, and what failed three times", () => {
    const failed = line({ repo: "c/d", outcome: "failed" });
    expect([...readProgress([line({}), failed], "1").settled]).toEqual(["a/b"]);
    expect(readProgress([failed, failed, failed], "1").settled).toContain(
      "c/d",
    );
  });

  it("does another version again but still counts its cost", () => {
    const { settled, usd } = readProgress([line({}), line({})], "2");
    expect(settled.size).toBe(0);
    expect(usd).toBeCloseTo(0.02);
  });

  it("survives a line cut off by a crash", () => {
    expect(parseLog(`${JSON.stringify(line({}))}\n{"repo":"x`)).toHaveLength(1);
  });

  it("refuses an option that is no number", () => {
    expect(numberOption([], "--limit", 7)).toBe(7);
    expect(() => numberOption(["--cap-usd", "lots"], "--cap-usd", 5)).toThrow();
    expect(() => numberOption(["--cap-usd"], "--cap-usd", 5)).toThrow();
  });
});

describe("runPaced", () => {
  const pace = { concurrency: 2, gapMs: 0, spentUsd: 0, mostUsd: 1 };

  it("never lets what runs at once pass the cap", async () => {
    const work = vi.fn(async () => ({ usd: 1, failed: false }));
    const run = await runPaced([1, 2, 3, 4, 5], { ...pace, capUsd: 3 }, work);
    expect(work).toHaveBeenCalledTimes(3);
    expect(run).toEqual({ spentUsd: 3, stopped: "the cap of $3 is reached" });
  });

  it("counts what earlier runs spent", async () => {
    const work = vi.fn(async () => ({ usd: 1, failed: false }));
    await runPaced([1], { ...pace, capUsd: 3, spentUsd: 2.5 }, work);
    expect(work).not.toHaveBeenCalled();
  });

  it("stops when everything fails", async () => {
    const work = vi.fn(async () => ({ usd: 0, failed: true }));
    const queue = Array.from({ length: 50 }, (_, index) => index);
    const run = await runPaced(
      queue,
      { ...pace, concurrency: 1, capUsd: 99 },
      work,
    );
    expect(work).toHaveBeenCalledTimes(6);
    expect(run.stopped).toBe("6 failures in a row");
  });
});

describe("lastMessage", () => {
  const stream = (...messages: object[]) =>
    messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join("");

  it("reads the cost of a finished run", () => {
    expect(
      lastMessage(
        stream(
          { status: "started" },
          { status: "complete", cost_summary: { amountUsd: 0.002 } },
        ),
      ),
    ).toEqual({ usd: 0.002 });
  });

  it("calls an error, or a stream that just ends, a failure", () => {
    expect(
      lastMessage(stream({ status: "error", error: "No", error_code: "X" })),
    ).toEqual({ usd: 0, error: "X: No" });
    expect(lastMessage(stream({ status: "started" })).error).toBeDefined();
  });
});
