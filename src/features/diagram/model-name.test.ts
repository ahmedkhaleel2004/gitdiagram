// @vitest-environment node
import { describe, expect, it } from "vitest";
import { modelDisplayName } from "./model-name";

describe("modelDisplayName", () => {
  it.each([
    ["muse-ember-1.1", "Muse Ember 1.1"],
    ["muse-ember-1.0", "Muse Ember 1.0"],
    ["gpt-6-luna", "GPT-6 Luna"],
    ["gpt-5.6-terra", "GPT-5.6 Terra"],
    ["gpt-5.6-terra-2026-07-09", "GPT-5.6 Terra"],
    ["gpt-6.2-sol", "GPT-6.2 Sol"],
    ["gpt-5-mini", "GPT-5 Mini"],
    ["gpt-5.4", "GPT-5.4"],
    ["gpt-oss-120b", "GPT Oss 120b"],
    ["o4-mini", "o4-mini"],
    ["gemini-3.8-flash", "Gemini 3.8 Flash"],
    ["llama-4-scout", "Llama 4 Scout"],
    ["claude-opus-5-5", "Claude Opus 5.5"],
    ["deepseekv4.1-flash-1214", "DeepSeek V4.1 Flash"],
    ["qwen.qwen3-coder-480b-a35b-instruct", "Qwen3 Coder"],
  ])("names %s as %s", (id, name) => {
    expect(modelDisplayName(id)).toBe(name);
  });

  it("shows an id it cannot read as it is", () => {
    expect(modelDisplayName("Some Model/v2")).toBe("Some Model/v2");
    expect(modelDisplayName("")).toBe("");
  });
});
