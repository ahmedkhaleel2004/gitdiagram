import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getGenerationProvider,
  getModel,
  getProvider,
  getProviderLabel,
  getGenerationServiceTier,
  shouldUseExactInputTokenCount,
  supportsTextVerbosity,
  usesSinglePassArchitecture,
} from "~/server/generate/model-config";

const ORIGINAL_ENV = { ...process.env };

describe("generation service tier", () => {
  it.each([
    "gpt-6-luna",
    "gpt-6-luna-2026-09-22",
    "gpt-5.6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra-2026-07-09",
  ])(
    "uses Fast mode for managed %s requests only when switched on",
    (model) => {
      expect(getGenerationServiceTier({ provider: "openai", model })).toBe(
        "default",
      );
      process.env.GENERATION_FAST_LANE = "1";
      expect(getGenerationServiceTier({ provider: "openai", model })).toBe(
        "priority",
      );
    },
  );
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

describe("getProvider", () => {
  it("recognizes OpenRouter as a first-class provider", () => {
    process.env.AI_PROVIDER = "openrouter";

    expect(getProvider()).toBe("openrouter");
    expect(getProviderLabel("openrouter")).toBe("OpenRouter");
  });

  it("recognizes Meta", () => {
    process.env.AI_PROVIDER = "meta";

    expect(getProvider()).toBe("meta");
    expect(getProviderLabel("meta")).toBe("Meta");
  });
});

describe("getGenerationProvider", () => {
  it("uses only free Ember 1.1 on the managed key, switching back at the cutoff without a restart", () => {
    process.env.AI_PROVIDER = "openai";
    process.env.META_API_KEY = "test-key";
    process.env.META_MODEL = "muse-ember-1.1";
    process.env.FREE_EMBER_UNTIL = "2026-12-16T07:55:00Z";
    const cutoff = Date.parse(process.env.FREE_EMBER_UNTIL);
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff - 1);
    try {
      expect(getGenerationProvider({})).toBe("meta");
      expect(getGenerationProvider({ apiKey: "user" })).toBe("openai");
      expect(getGenerationProvider({ complimentaryOnly: true })).toBe("openai");
      clock.mockReturnValue(cutoff);
      expect(getGenerationProvider({})).toBe("openai");
      clock.mockReturnValue(cutoff - 1);
      process.env.META_MODEL = "muse-ember-1.0";
      expect(getGenerationProvider({})).toBe("openai");
      process.env.META_MODEL = "muse-ember-1.1";
      delete process.env.META_API_KEY;
      expect(getGenerationProvider({})).toBe("openai");
    } finally {
      clock.mockRestore();
    }
  });

  it("puts Sarvam ahead of OpenAI for GitDiagram's own diagrams only", () => {
    process.env.AI_PROVIDER = "openai";
    process.env.SARVAM_API_KEY = "test-key";
    const sarvamDiagrams = true;
    expect(getGenerationProvider({ sarvamDiagrams })).toBe("sarvam");
    expect(
      getGenerationProvider({ sarvamDiagrams, complimentaryOnly: true }),
    ).toBe("sarvam");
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

  it("leaves the other providers as configured", () => {
    process.env.AI_PROVIDER = "openrouter";
    expect(getGenerationProvider({ apiKey: "sk-user" })).toBe("openrouter");

    delete process.env.AI_PROVIDER;
    expect(getGenerationProvider({ apiKey: "sk-user" })).toBe("openai");
  });
});

describe("getModel", () => {
  it("uses GPT-6 Luna as the OpenAI default", () => {
    delete process.env.OPENAI_MODEL;

    expect(getModel("openai")).toBe("gpt-6-luna");
  });

  it("preserves an explicit OpenAI model override", () => {
    process.env.OPENAI_MODEL = "gpt-5.6-terra";

    expect(getModel("openai")).toBe("gpt-5.6-terra");
  });

  it("uses GPT-5.6 Terra as the OpenRouter fallback", () => {
    delete process.env.OPENROUTER_MODEL;

    expect(getModel("openrouter")).toBe("openai/gpt-5.6-terra");
  });

  it("uses Muse Ember on Meta unless META_MODEL names another", () => {
    delete process.env.META_MODEL;
    expect(getModel("meta")).toBe("muse-ember-1.0");

    process.env.META_MODEL = "muse-spark-1.3";
    expect(getModel("meta")).toBe("muse-spark-1.3");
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

describe("supportsTextVerbosity", () => {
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
    expect(supportsTextVerbosity("openai", model)).toBe(true);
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
      expect(supportsTextVerbosity(provider, model)).toBe(false);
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
