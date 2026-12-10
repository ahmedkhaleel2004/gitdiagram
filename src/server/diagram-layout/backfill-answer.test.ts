import { describe, expect, it } from "vitest";

import { judgeBackfillAnswer } from "./backfill-answer";

describe("judgeBackfillAnswer", () => {
  it("marks done only a layout of the version it asked for", () => {
    expect(
      judgeBackfillAnswer(200, { status: "laid out", version: "v2" }, "v2"),
    ).toEqual({ kind: "done", outcome: "laid out" });
    // A container on an older image that laid out its own version.
    expect(
      judgeBackfillAnswer(200, { status: "laid out", version: "v1" }, "v2"),
    ).toEqual({ kind: "fatal", outcome: "answered for version v1, not v2" });
    expect(judgeBackfillAnswer(200, { status: "kept" }, "v2").kind).toBe(
      "fatal",
    );
  });

  it("marks done what no rerun would change", () => {
    expect(
      judgeBackfillAnswer(404, { reason: "no public diagram" }, "v2").kind,
    ).toBe("done");
    expect(
      judgeBackfillAnswer(422, { reason: "does not check out" }, "v2"),
    ).toEqual({ kind: "done", outcome: "refused: does not check out" });
  });

  it("asks a busy container again later, as long as it says (at most a minute)", () => {
    expect(judgeBackfillAnswer(503, { reason: "busy" }, "v2", "60")).toEqual({
      kind: "retry",
      outcome: "503 busy",
      waitMs: 60_000,
    });
    expect(judgeBackfillAnswer(503, {}, "v2", "3600")).toMatchObject({
      waitMs: 60_000,
    });
    expect(judgeBackfillAnswer(429, {}, "v2", null)).toMatchObject({
      kind: "retry",
      waitMs: 30_000,
    });
  });

  it("counts a wrong secret, another version and a failing server against the run", () => {
    for (const status of [401, 409, 500, 502, 504])
      expect(judgeBackfillAnswer(status, {}, "v2").kind).toBe("fatal");
    expect(judgeBackfillAnswer(400, { error: "bad" }, "v2")).toEqual({
      kind: "skip",
      outcome: "400 bad",
    });
  });
});
