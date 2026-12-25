import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { countInputTokens, estimateTokens } = vi.hoisted(() => ({
  countInputTokens: vi.fn(),
  estimateTokens: vi.fn(),
}));

vi.mock("~/server/generate/openai", () => ({
  countInputTokens,
  estimateTokens,
}));

import { estimateGenerationCost } from "~/server/generate/cost-estimate";

describe("estimateGenerationCost", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("prices one managed architecture request and leaves BYOK at standard stage rates", async () => {
    vi.stubEnv("GENERATION_FAST_LANE", "1");
    // The server's own key never waits for OpenAI to count.
    estimateTokens.mockReturnValue(100);
    const params = {
      provider: "openai" as const,
      model: "gpt-5.6-luna",
      analysisModel: "gpt-5.6-sol",
      prompt: "<readme>Demo</readme>",
    };
    const managed = await estimateGenerationCost(params);
    expect(countInputTokens).not.toHaveBeenCalled();
    const ownKey = await estimateGenerationCost({
      ...params,
      apiKey: "user-key",
    });
    expect(managed.costSummary.amountUsd).toBeCloseTo(0.481);
    expect(managed.costSummary.usage.outputTokens).toBe(8000);
    expect(ownKey.costSummary.usage.outputTokens).toBe(14000);
    expect(managed.graphServiceTier).toBe("priority");
    expect(ownKey.graphServiceTier).toBe("default");
  });
  beforeEach(() => {
    countInputTokens.mockReset();
    estimateTokens.mockReset();
    estimateTokens.mockImplementation((text: string) =>
      text.length === 0 ? 0 : Math.ceil(text.length / 3) + 32,
    );
    countInputTokens.mockImplementation(
      async ({ userPrompt }: { userPrompt: string }) => {
        if (userPrompt.includes("<validation_feedback>")) return 300;
        if (userPrompt.includes("<readme>")) return 100;
        return 200;
      },
    );
  });

  it("uses the stage policy and separates first-pass from repair graph inputs", async () => {
    const result = await estimateGenerationCost({
      provider: "openai",
      model: "gpt-5.6-terra",
      prompt: "<readme># Demo</readme><map>src/main.ts</map>",
      apiKey: "sk-user",
      includeGraphRepairInputTokens: true,
    });

    expect(result.explanationInputTokens).toBe(100);
    expect(result.graphStaticInputTokens).toBe(200);
    expect(result.graphRepairStaticInputTokens).toBe(300);
    expect(result.costSummary.usage).toMatchObject({
      inputTokens: 8_300,
      outputTokens: 14_000,
    });

    expect(countInputTokens).toHaveBeenCalledTimes(3);
    const calls = countInputTokens.mock.calls.map(([call]) => call);
    const explanationCall = calls.find(
      ({ userPrompt }) => !userPrompt.includes("<explanation>"),
    );
    const firstGraphCall = calls.find(
      ({ userPrompt }) =>
        userPrompt.includes("<explanation>") && !userPrompt.includes("<map>"),
    );
    const repairGraphCall = calls.find(
      ({ userPrompt }) =>
        userPrompt.includes("<explanation>") && userPrompt.includes("<map>"),
    );

    expect(explanationCall?.reasoningEffort).toBe("low");
    expect(firstGraphCall?.reasoningEffort).toBe("medium");
    expect(repairGraphCall?.reasoningEffort).toBe("medium");
    expect(firstGraphCall?.userPrompt).not.toContain("<previous_graph>");
    expect(firstGraphCall?.userPrompt).not.toContain("<validation_feedback>");
    expect(repairGraphCall?.userPrompt).toContain("src/main.ts");
  });

  it("skips repair-prompt counting when complimentary admission is not needed", async () => {
    const result = await estimateGenerationCost({
      provider: "openai",
      model: "gpt-5.6-terra",
      prompt: "<readme># Demo</readme><map>src/main.ts</map>",
      apiKey: "sk-user",
    });

    expect(countInputTokens).toHaveBeenCalledTimes(2);
    expect(result.graphRepairStaticInputTokens).toBeNull();
  });

  it("falls back to a local estimate for a provider counting failure", async () => {
    countInputTokens.mockRejectedValue(new Error("Provider unavailable"));

    const result = await estimateGenerationCost({
      provider: "openai",
      model: "gpt-5.6-terra",
      prompt: "<readme># Demo</readme><map>src/main.ts</map>",
      apiKey: "sk-user",
    });

    expect(countInputTokens).toHaveBeenCalled();
    expect(result.costSummary.note).toContain(
      "Some input tokens were approximated",
    );
  });

  it("propagates an AbortSignal instead of converting it to a local estimate", async () => {
    const controller = new AbortController();
    const abortReason = new DOMException(
      "Cost deadline exceeded",
      "TimeoutError",
    );
    countInputTokens.mockImplementation(async () => {
      controller.abort(abortReason);
      throw new Error("Provider request aborted");
    });

    await expect(
      estimateGenerationCost({
        provider: "openai",
        model: "gpt-5.6-terra",
        prompt: "<readme># Demo</readme><map>src/main.ts</map>",
        apiKey: "sk-user",
        signal: controller.signal,
      }),
    ).rejects.toBe(abortReason);
  });
});
