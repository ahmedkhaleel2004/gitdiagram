// @vitest-environment node
import { describe, expect, it } from "vitest";
import { modelLabel, modelLabels } from "./model-label";

describe("model labels", () => {
  it("names one model, or the director and the designers' model", () => {
    expect(modelLabel("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(modelLabel("claude-opus-5-5+gpt-6.1-sol")).toBe(
      "Claude Opus 5.5 and GPT-6.1 Sol",
    );
    expect(modelLabels("claude-opus-5-5+gpt-6.1-sol")).toEqual([
      "Claude Opus 5.5",
      "GPT-6.1 Sol",
    ]);
  });

  it("names the Haiku designer", () => {
    expect(modelLabel("claude-opus-5-6+claude-haiku-5-5")).toBe(
      "Claude Opus 5.6 and Claude Haiku 5.5",
    );
    expect(modelLabel("claude-opus-5-5+claude-haiku-5-5")).toBe(
      "Claude Opus 5.5 and Claude Haiku 5.5",
    );
  });

  it("names the Sonnet writer", () => {
    expect(modelLabel("claude-sonnet-5-6+claude-haiku-5-5")).toBe(
      "Claude Sonnet 5.6 and Claude Haiku 5.5",
    );
  });

  it("still names videos made with GPT-6 Sol", () => {
    expect(modelLabel("claude-opus-5-5+gpt-6-sol")).toBe(
      "Claude Opus 5.5 and GPT-6 Sol",
    );
  });
});
