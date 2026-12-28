import { afterEach, describe, expect, it } from "vitest";

import {
  getGenerationProvider,
  getModel,
  getGenerationServiceTier,
  isManagedOpenAIModel,
  shouldUseExactInputTokenCount,
  usesSinglePassArchitecture,
} from "~/server/generate/model-config";
import { resolvePricingModel } from "~/server/generate/pricing";

const ORIGINAL_ENV = { ...process.env };

describe("generation service tier", () => {
  it("uses Fast mode for managed requests only when switched on", () => {
    const model = "gpt-6-luna";
    expect(getGenerationServiceTier({ provider: "openai", model })).toBe(
      "default",
    );
    process.env.GENERATION_FAST_LANE = "1";
    expect(getGenerationServiceTier({ provider: "openai", model })).toBe(
      "priority",
    );
  });
  it("preserves standard billing for user keys and unsupported providers/models", () => {
    process.env.GENERATION_FAST_LANE = "1";
    for (const params of [
      {
        provider: "openai" as const,
        model: "gpt-5.6-luna",
        apiKey: "user-key",
      },
      { provider: "openai" as const, model: "gpt-5.4" },
      { provider: "openrouter" as const, model: "openai/gpt-5.6-sol" },
    ])
      expect(getGenerationServiceTier(params)).toBe("default");
  });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("getGenerationProvider", () => {
  it("puts Sarvam ahead of OpenAI for GitDiagram's own diagrams only", () => {
    process.env.AI_PROVIDER = "openai";
    process.env.SARVAM_API_KEY = "test-key";
    const sarvamDiagrams = true;
    expect(getGenerationProvider({ sarvamDiagrams })).toBe("sarvam");
    expect(getGenerationProvider({ sarvamDiagrams, apiKey: "sk-user" })).toBe(
      "openai",
    );
    expect(getGenerationProvider({ sarvamDiagrams: false })).toBe("openai");
    process.env.AI_PROVIDER = "openrouter";
    expect(getGenerationProvider({ sarvamDiagrams })).toBe("openrouter");
    process.env.AI_PROVIDER = "openai";
    delete process.env.SARVAM_API_KEY;
    expect(getGenerationProvider({ sarvamDiagrams })).toBe("openai");
  });

  it("sends a visitor's own key to OpenAI while the server runs on Meta", () => {
    process.env.AI_PROVIDER = "meta";

    expect(getGenerationProvider({})).toBe("meta");
    expect(getGenerationProvider({ apiKey: "  " })).toBe("meta");
    expect(getGenerationProvider({ apiKey: "sk-user" })).toBe("openai");
  });

  it("sends a visitor's own key to OpenAI while the server runs on TrustedRouter", () => {
    process.env.AI_PROVIDER = "trustedrouter";

    expect(getGenerationProvider({})).toBe("trustedrouter");
    expect(getGenerationProvider({ apiKey: "sk-user" })).toBe("openai");
  });

  it("leaves the other providers as configured", () => {
    process.env.AI_PROVIDER = "openrouter";
    expect(getGenerationProvider({ apiKey: "sk-user" })).toBe("openrouter");

    delete process.env.AI_PROVIDER;
    expect(getGenerationProvider({ apiKey: "sk-user" })).toBe("openai");
  });
});

describe("getModel", () => {
  it("preserves an explicit OpenAI model override", () => {
    process.env.OPENAI_MODEL = "gpt-5.6-terra";

    expect(getModel("openai")).toBe("gpt-5.6-terra");
  });

  it("uses Muse Ember on Meta unless META_MODEL names another", () => {
    delete process.env.META_MODEL;
    expect(getModel("meta")).toBe("muse-ember-1.0");

    process.env.META_MODEL = "muse-spark-1.3";
    expect(getModel("meta")).toBe("muse-spark-1.3");
  });
});

describe("TrustedRouter model", () => {
  it("uses TRUSTEDROUTER_MODEL, else a model with a known price", () => {
    delete process.env.TRUSTEDROUTER_MODEL;
    expect(getModel("trustedrouter")).toBe("openai/gpt-5.6-terra");
    expect(resolvePricingModel(getModel("trustedrouter"))).toBe(
      "gpt-5.6-terra",
    );

    process.env.TRUSTEDROUTER_MODEL = "openai/gpt-6-luna";
    expect(getModel("trustedrouter")).toBe("openai/gpt-6-luna");
  });
});

describe("shouldUseExactInputTokenCount", () => {
  it("keeps OpenRouter on the conservative local token fallback", () => {
    expect(
      shouldUseExactInputTokenCount({
        provider: "openrouter",
        apiKey: "apikey-test",
      }),
    ).toBe(false);
  });
});

describe("isManagedOpenAIModel", () => {
  it.each([
    "gpt-6-luna",
    "gpt-6-luna-2026-09-22",
    "gpt-5.6",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
    "gpt-5.6-terra-2026-07-09",
    " GPT-5.6-LUNA-2026-07-09 ",
  ])("accepts the supported OpenAI model %s", (model) => {
    expect(isManagedOpenAIModel("openai", model)).toBe(true);
  });

  it.each([
    ["openai", "gpt-6-luna-preview"],
    ["openai", "gpt-6-unknown"],
    ["openai", "gpt-5.4"],
    ["openai", "gpt-5.6-pro"],
    ["openai", "gpt-5.6-terra-preview"],
    ["openrouter", "gpt-5.6-terra"],
  ] as const)(
    "rejects unsupported provider/model pair %s/%s",
    (provider, model) => {
      expect(isManagedOpenAIModel(provider, model)).toBe(false);
    },
  );
});

describe("single-pass Luna architecture", () => {
  it.each(["gpt-6-luna", "gpt-6-luna-2026-09-22", "gpt-5.6-luna"])(
    "preserves one-pass generation and user-key billing for %s",
    (model) => {
      expect(usesSinglePassArchitecture({ provider: "openai", model })).toBe(
        true,
      );
      const userKey = {
        provider: "openai" as const,
        model,
        apiKey: "user-key",
      };
      expect(usesSinglePassArchitecture(userKey)).toBe(false);
      expect(getGenerationServiceTier(userKey)).toBe("default");
      expect(
        usesSinglePassArchitecture({ provider: "openrouter", model }),
      ).toBe(false);
    },
  );
});

describe("single-pass Muse Ember architecture", () => {
  it.each(["muse-ember-1.0", "muse-ember", "Muse-Ember-1.0"])(
    "draws %s in one pass on the server's Meta key only",
    (model) => {
      expect(usesSinglePassArchitecture({ provider: "meta", model })).toBe(
        true,
      );
      expect(usesSinglePassArchitecture({ provider: "openai", model })).toBe(
        false,
      );
      expect(
        usesSinglePassArchitecture({ provider: "openrouter", model }),
      ).toBe(false);
      expect(getGenerationServiceTier({ provider: "meta", model })).toBe(
        "default",
      );
    },
  );

  it("keeps other Meta models on two passes", () => {
    expect(
      usesSinglePassArchitecture({ provider: "meta", model: "muse-spark-1.3" }),
    ).toBe(false);
  });
});
