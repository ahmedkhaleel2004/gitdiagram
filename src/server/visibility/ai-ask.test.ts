import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({
  default: class {
    static RateLimitError = class extends Error {};
    static BadRequestError = class extends Error {};
    responses = { create };
  },
}));
vi.mock("~/server/model-fetch", () => ({ modelFetchOption: () => ({}) }));

import { askAssistant } from "./ai-ask";

const costOf = async (model: string, serviceTier: "flex" | "default") => {
  vi.stubEnv("AI_VISIBILITY_OPENAI_MODEL", model);
  create.mockResolvedValue({
    output: [],
    output_text: "",
    service_tier: serviceTier,
    usage: {
      input_tokens: 1_000_000,
      input_tokens_details: {
        cached_tokens: 400_000,
        cache_write_tokens: 200_000,
      },
      output_tokens: 100_000,
      total_tokens: 1_100_000,
    },
  });
  const signal = new AbortController().signal;
  return (await askAssistant("openai", "Q", "memory", signal)).costUsd;
};

describe("what a ChatGPT answer cost", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  // 400k plain tokens, 200k written to the cache at 1.25x, 400k read from it
  // at 0.05x or 0.1x, and 100k out.
  it.each([
    ["gpt-6.2-sol", 2.34],
    ["gpt-6.2-astra", 9.36],
    ["gpt-6.1-sol", 2.34],
    ["gpt-6-sol", 2.38],
    ["gpt-6-luna", 0.119],
    ["gpt-6-luna-2026-09-01", 0.119],
    ["gpt-5.6-sol", 4.76],
    ["gpt-5.6-terra", 2.58],
    ["gpt-5.6-luna", 0.258],
  ])("%s: $%d, and half on flex", async (model, usd) => {
    expect(await costOf(model, "default")).toBeCloseTo(usd, 9);
    expect(await costOf(model, "flex")).toBeCloseTo(usd / 2, 9);
  });

  it.each(["gpt-6-astra", "a-model-nobody-priced"])(
    "%s is priced high, $10 in and $50 out, so the spend cap errs safe",
    async (model) => {
      expect(await costOf(model, "default")).toBeCloseTo(11.9, 9);
      expect(await costOf(model, "flex")).toBeCloseTo(5.95, 9);
    },
  );
});
