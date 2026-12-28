import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const openAiMocks = vi.hoisted(() => ({
  clientOptions: vi.fn(),
  responsesCreate: vi.fn(),
  responsesParse: vi.fn(),
  responsesRetrieve: vi.fn(),
}));

vi.mock("openai", () => ({
  default: class MockOpenAI {
    constructor(options: unknown) {
      openAiMocks.clientOptions(options);
    }

    responses = {
      create: openAiMocks.responsesCreate,
      parse: openAiMocks.responsesParse,
      retrieve: openAiMocks.responsesRetrieve,
    };
  },
}));

import { UpstreamProviderError } from "~/server/generate/errors";
import {
  generateStructuredOutput,
  streamCompletion,
  wellFormedText,
} from "~/server/generate/openai";

async function* asAsyncEvents(events: unknown[]) {
  for (const event of events) {
    yield event;
  }
}

async function consume(stream: AsyncGenerator<string, void, void>) {
  const chunks: string[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

function completedEvents(text = "done") {
  return asAsyncEvents([
    { type: "response.output_text.delta", delta: text },
    {
      type: "response.completed",
      response: {
        id: "resp_test",
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

describe("prompt caching", () => {
  const request = { systemPrompt: "instructions", userPrompt: "repository" };

  it("saves only the instructions, never the repository's part", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-managed-test");
    openAiMocks.responsesCreate.mockResolvedValue(completedEvents());
    const { stream } = await streamCompletion({
      provider: "openai",
      model: "gpt-6-luna",
      ...request,
    });
    await consume(stream);
    expect(openAiMocks.responsesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt_cache_options: { mode: "explicit" },
        input: [
          {
            role: "system",
            content: [
              {
                type: "input_text",
                text: "instructions",
                prompt_cache_breakpoint: { mode: "explicit" },
              },
            ],
          },
          { role: "user", content: "repository" },
        ],
      }),
      undefined,
    );
  });

  it.each([
    ["openai", "gpt-5.4"],
    ["meta", "muse-ember-1.1"],
  ] as const)("sends %s %s no cache options", async (provider, model) => {
    vi.stubEnv("OPENAI_API_KEY", "sk-managed-test");
    vi.stubEnv("META_API_KEY", "meta-test");
    openAiMocks.responsesCreate.mockResolvedValue(completedEvents());
    const { stream } = await streamCompletion({ provider, model, ...request });
    await consume(stream);
    const sent = openAiMocks.responsesCreate.mock.calls[0]![0];
    expect(sent).not.toHaveProperty("prompt_cache_options");
    expect(sent.input[0]).toEqual({ role: "system", content: "instructions" });
  });
});

describe("OpenAI Responses text verbosity", () => {
  it.each(["gpt-5.6-luna", "gpt-6-luna"])(
    "requests Fast for managed %s and retains the tier actually served",
    async (model) => {
      vi.stubEnv("OPENAI_API_KEY", "sk-managed-test");
      vi.stubEnv("GENERATION_FAST_LANE", "1");
      openAiMocks.responsesCreate.mockResolvedValue(completedEvents());
      const stream = await streamCompletion({
        provider: "openai",
        model,
        systemPrompt: "system",
        userPrompt: "user",
      });
      await consume(stream.stream);
      expect(openAiMocks.responsesCreate).toHaveBeenCalledWith(
        expect.objectContaining({ service_tier: "priority" }),
        undefined,
      );
      openAiMocks.responsesParse.mockResolvedValue({
        output_parsed: { ok: true },
        output_text: '{"ok":true}',
        service_tier: "default",
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      });
      const graph = await generateStructuredOutput({
        provider: "openai",
        model,
        systemPrompt: "system",
        userPrompt: "user",
        schema: z.object({ ok: z.boolean() }),
        schemaName: "test",
      });
      expect(openAiMocks.responsesParse).toHaveBeenCalledWith(
        expect.objectContaining({ service_tier: "priority" }),
        undefined,
      );
      expect(graph.usage?.serviceTier).toBe("default");
    },
  );
  it("calls Meta's Responses API with the server's Meta key and no OpenAI-only fields", async () => {
    vi.stubEnv("META_API_KEY", "meta-key");
    openAiMocks.responsesCreate.mockResolvedValue(completedEvents());

    const result = await streamCompletion({
      provider: "meta",
      model: "muse-ember-1.0",
      systemPrompt: "system",
      userPrompt: "user",
      reasoningEffort: "low",
      textVerbosity: "low",
      clientRequestId: "session:explanation",
    });

    expect(await consume(result.stream)).toEqual(["done"]);
    expect(openAiMocks.clientOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "meta-key",
        baseURL: "https://api.meta.ai/v1",
        maxRetries: 0,
      }),
    );
    const [body, options] = openAiMocks.responsesCreate.mock.calls[0] ?? [];
    expect(body).toMatchObject({
      model: "muse-ember-1.0",
      reasoning: { effort: "low" },
    });
    expect(body).not.toHaveProperty("service_tier");
    expect(body).not.toHaveProperty("text");
    expect(options).toBeUndefined();
    vi.unstubAllEnvs();
  });
  it("bounds costly requests and attaches a production correlation id", async () => {
    openAiMocks.responsesCreate.mockResolvedValue(completedEvents());
    const signal = new AbortController().signal;

    const result = await streamCompletion({
      provider: "openai",
      model: "gpt-5.6-terra",
      systemPrompt: "system",
      userPrompt: "user",
      apiKey: "sk-test",
      signal,
      clientRequestId: "session:explanation",
    });

    await consume(result.stream);
    expect(openAiMocks.responsesCreate.mock.calls[0]?.[0]).not.toHaveProperty(
      "max_output_tokens",
    );
    expect(openAiMocks.clientOptions).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0, timeout: 150_000 }),
    );
    expect(openAiMocks.responsesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ service_tier: "default" }),
      {
        signal,
        headers: { "X-Client-Request-Id": "session:explanation" },
      },
    );
  });

  it("sends text.verbosity for an exact dated GPT-5.6 streaming model", async () => {
    openAiMocks.responsesCreate.mockResolvedValue(completedEvents());

    const result = await streamCompletion({
      provider: "openai",
      model: "gpt-5.6-terra-2026-07-09",
      systemPrompt: "system",
      userPrompt: "user",
      apiKey: "sk-test",
      textVerbosity: "low",
    });

    await expect(consume(result.stream)).resolves.toEqual(["done"]);
    await expect(result.usagePromise).resolves.toMatchObject({
      totalTokens: 15,
    });
    expect(openAiMocks.responsesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ text: { verbosity: "low" } }),
      undefined,
    );
  });

  it("omits text.verbosity for unsupported models and providers", async () => {
    openAiMocks.responsesCreate
      .mockResolvedValueOnce(completedEvents())
      .mockResolvedValueOnce(completedEvents());

    const oldModelResult = await streamCompletion({
      provider: "openai",
      model: "gpt-5.4",
      systemPrompt: "system",
      userPrompt: "user",
      apiKey: "sk-test",
      textVerbosity: "low",
    });
    await consume(oldModelResult.stream);

    const proxyResult = await streamCompletion({
      provider: "openrouter",
      model: "gpt-5.6-terra",
      systemPrompt: "system",
      userPrompt: "user",
      apiKey: "sk-test",
      textVerbosity: "low",
    });
    await consume(proxyResult.stream);

    expect(openAiMocks.responsesCreate.mock.calls[1]?.[0]).not.toHaveProperty(
      "service_tier",
    );
    for (const [body] of openAiMocks.responsesCreate.mock.calls) {
      expect(body).not.toHaveProperty("text");
    }
  });

  it("merges verbosity with the structured-output text format", async () => {
    const schema = z.object({ value: z.string() });
    openAiMocks.responsesParse.mockResolvedValue({
      output_parsed: { value: "ok" },
      output_text: '{"value":"ok"}',
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    });

    await generateStructuredOutput({
      provider: "openai",
      model: "gpt-5.6-luna",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
      schemaName: "payload",
      apiKey: "sk-test",
      textVerbosity: "low",
    });

    const [body] = openAiMocks.responsesParse.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(body.service_tier).toBe("default");
    expect(body).not.toHaveProperty("max_output_tokens");
    expect(body.text).toEqual(
      expect.objectContaining({
        format: expect.objectContaining({ type: "json_schema" }),
        verbosity: "low",
      }),
    );
  });
});

describe("OpenAI Responses incomplete streams", () => {
  it("fails even when an incomplete response already emitted visible output", async () => {
    openAiMocks.responsesCreate.mockResolvedValue(
      asAsyncEvents([
        { type: "response.output_text.delta", delta: "partial" },
        {
          type: "response.incomplete",
          response: {
            id: "resp_incomplete",
            incomplete_details: { reason: "max_output_tokens" },
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        },
      ]),
    );

    const result = await streamCompletion({
      provider: "openai",
      model: "gpt-5.6-terra",
      systemPrompt: "system",
      userPrompt: "user",
      apiKey: "sk-test",
      textVerbosity: "low",
    });

    await expect(consume(result.stream)).rejects.toThrow(
      "OpenAI response incomplete: max_output_tokens.",
    );
    await expect(result.usagePromise).resolves.toBeNull();
  });

  it("rejects a stream that ends without a terminal response event", async () => {
    openAiMocks.responsesCreate.mockResolvedValue(
      asAsyncEvents([{ type: "response.output_text.delta", delta: "partial" }]),
    );

    const result = await streamCompletion({
      provider: "openai",
      model: "gpt-5.6-terra",
      systemPrompt: "system",
      userPrompt: "user",
      apiKey: "sk-test",
    });

    await expect(consume(result.stream)).rejects.toThrow(
      "OpenAI stream ended before response.completed.",
    );
    await expect(result.usagePromise).resolves.toBeNull();
  });
});

describe("TrustedRouter", () => {
  it("sends the server's TrustedRouter key and the app title to TrustedRouter", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-managed-test");
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-test");
    vi.stubEnv("TRUSTEDROUTER_API_KEY", "tr-test");
    openAiMocks.responsesCreate.mockResolvedValue(completedEvents());

    const { stream } = await streamCompletion({
      provider: "trustedrouter",
      model: "openai/gpt-5.6-terra",
      systemPrompt: "system",
      userPrompt: "user",
      textVerbosity: "low",
    });
    await consume(stream);

    expect(openAiMocks.clientOptions).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        apiKey: "tr-test",
        baseURL: "https://api.trustedrouter.com/v1",
        defaultHeaders: { "X-Title": "GitDiagram" },
      }),
    );
    const [body] = openAiMocks.responsesCreate.mock.calls[0]!;
    expect(body.model).toBe("openai/gpt-5.6-terra");
    expect(body).not.toHaveProperty("service_tier");
    expect(body).not.toHaveProperty("text");
  });

  it("names TrustedRouter when a model rejects the graph schema", async () => {
    openAiMocks.responsesParse.mockRejectedValue(
      Object.assign(new Error("400 response_format is not supported."), {
        status: 400,
      }),
    );

    await expect(
      generateStructuredOutput({
        provider: "trustedrouter",
        model: "some/model",
        systemPrompt: "system",
        userPrompt: "user",
        schema: z.object({ value: z.string() }),
        schemaName: "payload",
        apiKey: "tr-test",
      }),
    ).rejects.toThrow(
      "TrustedRouter model does not support the required structured graph output: 400 response_format is not supported.",
    );
  });
});

describe("generateStructuredOutput error classification", () => {
  const schema = z.object({ value: z.string() });

  function requestStructuredOutput() {
    return generateStructuredOutput({
      provider: "openrouter",
      model: "some/openrouter-model",
      systemPrompt: "system",
      userPrompt: "user",
      schema,
      schemaName: "payload",
      apiKey: "sk-or-test",
    });
  }

  it("propagates an abort unchanged instead of calling it a capability failure", async () => {
    const abortError = new DOMException(
      "The operation was aborted.",
      "AbortError",
    );
    openAiMocks.responsesParse.mockRejectedValue(abortError);

    await expect(requestStructuredOutput()).rejects.toBe(abortError);
  });

  it("propagates a timeout unchanged instead of calling it a capability failure", async () => {
    const timeoutError = new DOMException(
      "The operation timed out.",
      "TimeoutError",
    );
    openAiMocks.responsesParse.mockRejectedValue(timeoutError);

    await expect(requestStructuredOutput()).rejects.toBe(timeoutError);
  });

  it("keeps a rate limit as a plain upstream error, not a capability failure", async () => {
    openAiMocks.responsesParse.mockRejectedValue(
      Object.assign(new Error("429 Rate limit exceeded, retry shortly."), {
        status: 429,
      }),
    );

    const error: unknown = await requestStructuredOutput().then(
      () => {
        throw new Error("expected rejection");
      },
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(UpstreamProviderError);
    expect((error as Error).message).toBe(
      "429 Rate limit exceeded, retry shortly.",
    );
  });

  it("labels a schema rejection as a structured output capability failure", async () => {
    openAiMocks.responsesParse.mockRejectedValue(
      Object.assign(
        new Error("404 No endpoints found that support response_format."),
        { status: 404 },
      ),
    );

    const request = requestStructuredOutput();
    await expect(request).rejects.toBeInstanceOf(UpstreamProviderError);
    await expect(request).rejects.toThrow(
      "OpenRouter model does not support the required structured graph output: 404 No endpoints found that support response_format.",
    );
  });

  it("labels a response that ignored the schema as a capability failure", async () => {
    openAiMocks.responsesParse.mockResolvedValue({
      output_parsed: null,
      output_text: "not json",
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    });

    const request = requestStructuredOutput();
    await expect(request).rejects.toBeInstanceOf(UpstreamProviderError);
    await expect(request).rejects.toThrow(
      "OpenRouter model does not support the required structured graph output: Structured output parsing returned no parsed payload.",
    );
  });
});

describe("wellFormedText", () => {
  it("replaces half an emoji and keeps whole ones", () => {
    const whole = "ok \u{1F600} done";
    expect(wellFormedText(whole)).toBe(whole);
    expect(wellFormedText("a\uD83D b")).toBe("a\uFFFD b");
    expect(wellFormedText("a\uDE00b")).toBe("a\uFFFDb");
    expect(wellFormedText("end\uD83D")).toBe("end\uFFFD");
    expect(JSON.stringify(wellFormedText("x\uD83D"))).not.toContain("\\u");
  });
});
