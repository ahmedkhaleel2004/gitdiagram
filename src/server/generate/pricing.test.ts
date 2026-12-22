import { describe, expect, it } from "vitest";

import {
  createEstimateCostSummary,
  createCostSummary,
  combineCostSummaries,
  estimateTextTokenCostUsd,
  normalizeGenerationUsage,
  resolvePricingModel,
} from "~/server/generate/pricing";

describe("resolvePricingModel", () => {
  it("keeps GPT-5.6 Terra on its own pricing tier", () => {
    expect(resolvePricingModel("gpt-5.6-terra")).toBe("gpt-5.6-terra");
    expect(resolvePricingModel("gpt-5.6-terra-2026-07-09")).toBe(
      "gpt-5.6-terra",
    );
  });

  it("keeps GPT-6.1 Sol apart from GPT-6 Sol, dated snapshots included", () => {
    expect(resolvePricingModel("gpt-6.1-sol")).toBe("gpt-6.1-sol");
    expect(resolvePricingModel("gpt-6.1-sol-2026-09-20")).toBe("gpt-6.1-sol");
    expect(resolvePricingModel("openai/gpt-6.1-sol")).toBe("gpt-6.1-sol");
    expect(resolvePricingModel("gpt-6-sol")).toBe("gpt-6-sol");
  });

  it("prices the GPT-5.6 alias as Sol", () => {
    expect(resolvePricingModel("gpt-5.6")).toBe("gpt-5.6-sol");
  });

  it("maps OpenRouter model ids onto their underlying pricing tier", () => {
    expect(resolvePricingModel("openai/gpt-5.4")).toBe("gpt-5.4");
    expect(resolvePricingModel("openai/gpt-5.6-terra")).toBe("gpt-5.6-terra");
  });

  it("does not substitute unrelated pricing for an unknown provider model", () => {
    expect(resolvePricingModel("anthropic/claude-opus-5")).toBeNull();
    expect(() =>
      estimateTextTokenCostUsd("anthropic/claude-opus-5", 1_000_000, 1_000_000),
    ).toThrow("Cost information is unavailable");
  });
});

describe("estimateTextTokenCostUsd", () => {
  it("uses GPT-5.6 Terra pricing for cost estimates", () => {
    const result = estimateTextTokenCostUsd(
      "gpt-5.6-terra",
      1_000_000,
      1_000_000,
    );

    expect(result.pricingModel).toBe("gpt-5.6-terra");
    expect(result.pricing.inputPerMillionUsd).toBe(2);
    expect(result.pricing.outputPerMillionUsd).toBe(12);
    expect(result.costUsd).toBe(14);
  });
});

describe("normalizeGenerationUsage", () => {
  it("maps API usage fields into the shared token usage shape", () => {
    const result = normalizeGenerationUsage({
      input_tokens: 120,
      output_tokens: 80,
      total_tokens: 200,
      input_tokens_details: {
        cached_tokens: 30,
      },
      output_tokens_details: {
        reasoning_tokens: 12,
      },
    });

    expect(result).toEqual({
      inputTokens: 120,
      outputTokens: 80,
      totalTokens: 200,
      cachedInputTokens: 30,
      reasoningTokens: 12,
    });
  });
});

describe("createEstimateCostSummary", () => {
  it("returns an approximate estimate without multiplier-based math", () => {
    const result = createEstimateCostSummary({
      model: "gpt-5.6-terra",
      explanationInputTokens: 100,
      graphStaticInputTokens: 200,
      approximate: true,
    });

    expect(result.kind).toBe("estimate");
    expect(result.approximate).toBe(true);
    expect(result.usage.inputTokens).toBe(8_300);
    expect(result.usage.outputTokens).toBe(14_000);
    expect(result.note).toContain(
      "estimated output usage; actual usage may be higher",
    );
  });
});

describe("mixed-model measured costs", () => {
  it("applies cache read discounts, cache write rates, and the returned tier", () => {
    const cost = createCostSummary({
      kind: "actual",
      model: "gpt-5.6-terra",
      approximate: false,
      usage: {
        inputTokens: 1000,
        outputTokens: 100,
        totalTokens: 1100,
        cachedInputTokens: 400,
        cacheWriteTokens: 200,
        serviceTier: "priority",
      },
    });
    // 400 ordinary at $2 + 400 reads at $0.20 + 200 writes at $2.50 + output at $12, then Fast 2x.
    expect(cost.amountUsd).toBeCloseTo(
      ((400 * 2 + 400 * 0.2 + 200 * 2.5 + 100 * 12) * 2) / 1e6,
      10,
    );
  });
  it("prices Muse Ember with cheap cache reads and no cache-write premium", () => {
    expect(resolvePricingModel("muse-ember-1.0")).toBe("muse-ember-1.0");
    expect(resolvePricingModel("meta/muse-ember")).toBe("muse-ember-1.0");
    const { amountUsd } = createCostSummary({
      kind: "actual",
      model: "muse-ember-1.0",
      approximate: false,
      usage: {
        inputTokens: 1000,
        outputTokens: 100,
        totalTokens: 1100,
        cachedInputTokens: 400,
        cacheWriteTokens: 200,
      },
    });
    // 600 input at $0.10 + 400 reads at $0.004 + output at $0.50.
    expect(amountUsd).toBeCloseTo(
      (600 * 0.1 + 400 * 0.004 + 100 * 0.5) / 1e6,
      12,
    );
  });
  it("prices Muse Ember 1.1 at its own, lower rate", () => {
    expect(resolvePricingModel("muse-ember-1.1")).toBe("muse-ember-1.1");
    const { amountUsd } = createCostSummary({
      kind: "actual",
      model: "muse-ember-1.1",
      approximate: false,
      usage: {
        inputTokens: 1000,
        outputTokens: 100,
        totalTokens: 1100,
        cachedInputTokens: 400,
        cacheWriteTokens: 0,
      },
    });
    expect(amountUsd).toBeCloseTo(
      (600 * 0.07 + 400 * 0.0028 + 100 * 0.35) / 1e6,
      12,
    );
  });
  it("prices GPT-6.1 Sol cache reads at 0.05× input, GPT-6 Sol at 0.1×", () => {
    const cost = (model: string) =>
      createCostSummary({
        kind: "actual",
        model,
        approximate: false,
        usage: {
          inputTokens: 1000,
          outputTokens: 100,
          totalTokens: 1100,
          cachedInputTokens: 400,
          cacheWriteTokens: 200,
        },
      }).amountUsd;
    // 400 ordinary at $2 + 400 reads + 200 writes at $2.50 + output at $10.
    expect(cost("gpt-6.1-sol")).toBeCloseTo(
      (400 * 2 + 400 * 0.1 + 200 * 2.5 + 100 * 10) / 1e6,
      10,
    );
    expect(cost("gpt-6-sol")).toBeCloseTo(
      (400 * 2 + 400 * 0.2 + 200 * 2.5 + 100 * 10) / 1e6,
      10,
    );
  });
  it("adds Terra analysis and Luna graph costs without repricing combined tokens", () => {
    const stage = (model: string) =>
      createCostSummary({
        kind: "actual",
        model,
        approximate: false,
        usage: { inputTokens: 1000, outputTokens: 1000, totalTokens: 2000 },
      });
    const total = combineCostSummaries([
      stage("gpt-5.6-terra"),
      stage("gpt-5.6-luna"),
    ]);
    expect(total.amountUsd).toBeCloseTo(0.0154, 10);
    expect(total.pricingModel).toBe("gpt-5.6-terra + gpt-5.6-luna");
    expect(total.usage.totalTokens).toBe(4000);
  });
  it("prices mixed-model estimates by stage with an uncached-write upper bound", () => {
    const total = createEstimateCostSummary({
      model: "gpt-5.6-luna",
      analysisModel: "gpt-5.6-terra",
      explanationInputTokens: 1000,
      graphStaticInputTokens: 200,
      approximate: true,
    });
    expect(total.amountUsd).toBeCloseTo(
      (1000 * 2 + 8000 * 12 + 8200 * 0.2 + 6000 * 1.2) / 1e6,
      10,
    );
  });
});

describe("GPT-6 Luna pricing", () => {
  it.each(["gpt-6-luna", "gpt-6-luna-2026-09-22", "openai/gpt-6-luna"])(
    "resolves %s without falling back to an older model",
    (model) => {
      expect(resolvePricingModel(model)).toBe("gpt-6-luna");
      expect(
        estimateTextTokenCostUsd(model, 1_000_000, 1_000_000).costUsd,
      ).toBeCloseTo(0.6);
      expect(
        estimateTextTokenCostUsd(model, 1_000_000, 1_000_000, "priority")
          .costUsd,
      ).toBeCloseTo(1.2);
    },
  );
  it.each(["default", "priority", "fast"])(
    "prices cache reads/writes at the returned %s tier",
    (serviceTier) => {
      const cost = createCostSummary({
        kind: "actual",
        model: "gpt-6-luna",
        approximate: false,
        usage: {
          inputTokens: 1000,
          outputTokens: 100,
          totalTokens: 1100,
          cachedInputTokens: 400,
          cacheWriteTokens: 200,
          serviceTier,
        },
      });
      expect(cost.amountUsd).toBeCloseTo(
        ((400 * 0.1 + 400 * 0.01 + 200 * 0.125 + 100 * 0.5) / 1e6) *
          (serviceTier === "default" ? 1 : 2),
        10,
      );
      expect(cost.approximate).toBe(false);
    },
  );
  it("includes Fast pricing in a one-pass reservation", () => {
    const cost = createEstimateCostSummary({
      model: "gpt-6-luna",
      singlePass: true,
      explanationInputTokens: 1000,
      graphStaticInputTokens: 200,
      approximate: true,
      analysisServiceTier: "priority",
      graphServiceTier: "priority",
    });
    expect(cost.amountUsd).toBeCloseTo(
      ((1000 * 0.1 + 8000 * 0.5) * 2) / 1e6,
      10,
    );
  });
});

describe("DeepSeek V4.1 Flash pricing", () => {
  it("turns Sarvam's rupee prices, cached input included, into dollars", () => {
    const { amountUsd, approximate } = createCostSummary({
      kind: "actual",
      model: "deepseekv4.1-flash-1214",
      approximate: false,
      usage: {
        inputTokens: 15_000,
        outputTokens: 2_500,
        totalTokens: 17_500,
        cachedInputTokens: 5_000,
      },
    });
    const rupees = (10_000 * 14 + 5_000 * 0.25 + 2_500 * 55) / 1e6;
    expect(amountUsd).toBeCloseTo(rupees / 92.6, 10);
    expect(approximate).toBe(false);
  });
});
