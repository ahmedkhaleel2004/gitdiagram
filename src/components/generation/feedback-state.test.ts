// @vitest-environment node
import { expect, it } from "vitest";
import { feedbackState, pourPhase } from "./feedback-state";

it("pours while the run waits on the model, slows while words stream, stops otherwise", () => {
  expect(pourPhase({ status: "started" }, true, false, false)).toBe("wait");
  expect(pourPhase({ status: "explanation" }, true, false, false)).toBe("wait");
  expect(pourPhase({ status: "explanation_chunk" }, true, false, false)).toBe(
    "stream",
  );
  expect(pourPhase({ status: "graph" }, true, false, false)).toBe("wait");
  expect(pourPhase({ status: "started" }, true, false, true)).toBe("rest");
  expect(pourPhase({ status: "error" }, true, true, false)).toBe("off");
  expect(pourPhase({ status: "complete" }, false, false, false)).toBe("off");
});

it("says a backup model took over until the drawing starts", () => {
  const notice = "Drawing it with GPT-6 Luna instead.";
  const shown = (status: "explanation_chunk" | "diagram_compiling") =>
    feedbackState({ status, notice, lastActivityAt: 0 }, true, false, 21, 0)
      .description;
  expect(shown("explanation_chunk")).toBe(notice);
  expect(shown("diagram_compiling")).toBe("");
});

it("calls a lost connection that, not a failed diagram", () => {
  const state = { status: "error", errorCode: "CONNECTION_LOST" } as const;
  expect(feedbackState(state, false, false, 40, 0).title).toBe(
    "Connection lost",
  );
});
