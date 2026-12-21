import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ZodType } from "zod";

import type { GenerationTokenUsage } from "~/features/diagram/cost";
import {
  rethrowAsUpstreamProviderError,
  UpstreamProviderError,
} from "~/server/generate/errors";
import { streamBedrock } from "~/server/generate/bedrock";
import type { ChatDiagramRequest } from "~/server/generate/chat-completions";
import {
  getProviderLabel,
  getGenerationServiceTier,
  supportsExplicitPromptCache,
  supportsTextVerbosity,
  type AIProvider,
} from "~/server/generate/model-config";
import { normalizeGenerationUsage } from "~/server/generate/pricing";
import { streamSarvam } from "~/server/generate/sarvam";
import {
  modelFetchOption,
  relayedModelFetchOption,
} from "~/server/model-fetch";

export type ReasoningEffort = "low" | "medium" | "high";
type TextVerbosity = "low" | "medium" | "high";

const AI_REQUEST_TIMEOUT_MS = 150_000;
const AI_MAX_RETRIES = 0;
const API_KEY_ENV: Record<AIProvider, string> = {
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  meta: "META_API_KEY",
  bedrock: "BEDROCK_API_KEY",
  sarvam: "SARVAM_API_KEY",
};
// These speak chat completions; the rest speak the Responses API.
const CHAT_STREAMS = { bedrock: streamBedrock, sarvam: streamSarvam };
// Meta's Model API speaks the Responses API this file already uses.
const META_BASE_URL = "https://api.meta.ai/v1";

function getEnvApiKey(provider: AIProvider): string | undefined {
  return process.env[API_KEY_ENV[provider]]?.trim();
}

function getOpenRouterHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const siteUrl = process.env.OPENROUTER_SITE_URL?.trim();
  const appName = process.env.OPENROUTER_APP_NAME?.trim() || "GitDiagram";

  if (siteUrl) {
    headers["HTTP-Referer"] = siteUrl;
  }

  if (appName) {
    headers["X-OpenRouter-Title"] = appName;
  }

  return headers;
}

function createClient(provider: AIProvider, apiKey: string): OpenAI {
  if (provider === "openrouter") {
    return new OpenAI({
      apiKey,
      baseURL: "https://openrouter.ai/api/v1",
      defaultHeaders: getOpenRouterHeaders(),
      maxRetries: AI_MAX_RETRIES,
      timeout: AI_REQUEST_TIMEOUT_MS,
      ...modelFetchOption(),
    });
  }

  if (provider === "meta") {
    return new OpenAI({
      apiKey,
      baseURL: META_BASE_URL,
      maxRetries: AI_MAX_RETRIES,
      timeout: AI_REQUEST_TIMEOUT_MS,
      ...relayedModelFetchOption(),
    });
  }

  return new OpenAI({
    apiKey,
    maxRetries: AI_MAX_RETRIES,
    timeout: AI_REQUEST_TIMEOUT_MS,
    ...modelFetchOption(),
  });
}

function buildRequestOptions(params: {
  provider: AIProvider;
  signal?: AbortSignal;
  clientRequestId?: string;
}) {
  const headers =
    params.provider === "openai" && params.clientRequestId
      ? { "X-Client-Request-Id": params.clientRequestId }
      : undefined;

  if (!params.signal && !headers) {
    return undefined;
  }

  return {
    ...(params.signal ? { signal: params.signal } : {}),
    ...(headers ? { headers } : {}),
  };
}

function resolveApiKey(provider: AIProvider, overrideApiKey?: string): string {
  const apiKey = overrideApiKey?.trim() || getEnvApiKey(provider);
  if (!apiKey) {
    throw new Error(
      `Missing ${getProviderLabel(provider)} API key. Set ${API_KEY_ENV[provider]} or provide api_key in request.`,
    );
  }
  return apiKey;
}

// Half of an emoji (a lone UTF-16 surrogate) cut out of a repository file.
// Meta's API rejects the whole request over one ("unexpected end of hex
// escape"), so every prompt goes out with them replaced by U+FFFD.
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function wellFormedText(text: string): string {
  return text.replace(LONE_SURROGATE, "\uFFFD");
}

function buildMessages(systemPrompt: string, userPrompt: string) {
  return [
    { role: "system" as const, content: wellFormedText(systemPrompt) },
    { role: "user" as const, content: wellFormedText(userPrompt) },
  ];
}

/**
 * The prompt, with only the instructions saved to OpenAI's prompt cache. Left
 * alone, OpenAI also saves the repository's part, which is never sent twice,
 * and charges 1.25x for it: 12% of a diagram's cost (experiments/diagram-flex).
 */
function buildPrompt(params: {
  provider: AIProvider;
  model: string;
  systemPrompt: string;
  userPrompt: string;
}) {
  const [system, user] = buildMessages(params.systemPrompt, params.userPrompt);
  if (!supportsExplicitPromptCache(params.provider, params.model)) {
    return { input: [system!, user!] };
  }
  return {
    prompt_cache_options: { mode: "explicit" as const },
    input: [
      {
        role: "system" as const,
        content: [
          {
            type: "input_text" as const,
            text: system!.content,
            prompt_cache_breakpoint: { mode: "explicit" as const },
          },
        ],
      },
      user!,
    ],
  };
}

export function estimateTokens(text: string): number {
  // Conservative local estimate used when we deliberately avoid billable count calls.
  return text.length === 0 ? 0 : Math.ceil(text.length / 3) + 32;
}

interface StreamCompletionParams {
  provider: AIProvider;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey?: string;
  reasoningEffort?: ReasoningEffort;
  textVerbosity?: TextVerbosity;
  outputSchema?: ZodType;
  signal?: AbortSignal;
  clientRequestId?: string;
}

interface StructuredCompletionParams<T> {
  provider: AIProvider;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  schema: ZodType<T>;
  schemaName: string;
  apiKey?: string;
  reasoningEffort?: ReasoningEffort;
  textVerbosity?: TextVerbosity;
  signal?: AbortSignal;
  clientRequestId?: string;
}

interface StreamCompletionResult {
  stream: AsyncGenerator<string, void, void>;
  usagePromise: Promise<GenerationTokenUsage | null>;
}

const NO_PARSED_STRUCTURED_PAYLOAD_ERROR =
  "Structured output parsing returned no parsed payload.";

// OpenRouter fronts many models, and only some honor the strict json_schema
// response format the graph stage requires. Only a request rejected over the
// schema itself (a 4xx that names the response format) or a response that
// ignored it entirely indicates a capability problem; rate limits, auth
// failures, and transient network faults must keep their own meaning so
// abort/timeout propagation and status-based handling stay intact.
const STRUCTURED_OUTPUT_REJECTION_STATUSES = new Set([400, 404, 422]);
const STRUCTURED_OUTPUT_REJECTION_PATTERN =
  /structured outputs?|response_format|json_schema|text\.format/i;

function isStructuredOutputRejection(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  if (error.message === NO_PARSED_STRUCTURED_PAYLOAD_ERROR) {
    return true;
  }

  // Duck-typed rather than `instanceof OpenAI.APIError` so classification does
  // not depend on which SDK error subclass (or mock) produced the failure.
  const status = (error as { status?: unknown }).status;
  return (
    typeof status === "number" &&
    STRUCTURED_OUTPUT_REJECTION_STATUSES.has(status) &&
    STRUCTURED_OUTPUT_REJECTION_PATTERN.test(error.message)
  );
}

function getResponseFailureMessage(response: {
  error?: { message?: string | null } | null;
  incomplete_details?: { reason?: string | null } | null;
}): string {
  if (response.error?.message) {
    return response.error.message;
  }

  if (response.incomplete_details?.reason) {
    return `OpenAI response incomplete: ${response.incomplete_details.reason}.`;
  }

  return "OpenAI response did not complete successfully.";
}

async function retrieveUsageFromResponseId(
  client: OpenAI,
  provider: AIProvider,
  responseId: string | undefined,
  signal?: AbortSignal,
  clientRequestId?: string,
): Promise<GenerationTokenUsage | null> {
  if (!responseId) {
    return null;
  }

  const response = await client.responses.retrieve(
    responseId,
    undefined,
    buildRequestOptions({ provider, signal, clientRequestId }),
  );
  return normalizeGenerationUsage(response.usage, response.service_tier);
}

function streamChatProvider(
  provider: keyof typeof CHAT_STREAMS,
  request: ChatDiagramRequest,
): StreamCompletionResult {
  let resolveUsage!: (usage: GenerationTokenUsage | null) => void;
  const usagePromise = new Promise<GenerationTokenUsage | null>((resolve) => {
    resolveUsage = resolve;
  });
  async function* outputStream(): AsyncGenerator<string, void, void> {
    try {
      resolveUsage(yield* CHAT_STREAMS[provider](request));
    } catch (error) {
      rethrowAsUpstreamProviderError(error);
    } finally {
      // After a failure or an early return; a no-op once it has settled.
      resolveUsage(null);
    }
  }
  return { stream: outputStream(), usagePromise };
}

export async function streamCompletion({
  provider,
  model,
  systemPrompt,
  userPrompt,
  apiKey,
  reasoningEffort,
  textVerbosity,
  outputSchema,
  signal,
  clientRequestId,
}: StreamCompletionParams): Promise<StreamCompletionResult> {
  if (provider === "bedrock" || provider === "sarvam") {
    if (!outputSchema)
      throw new Error(`${getProviderLabel(provider)} diagrams need a schema.`);
    return streamChatProvider(provider, {
      apiKey: resolveApiKey(provider),
      model,
      systemPrompt: wellFormedText(systemPrompt),
      userPrompt: wellFormedText(userPrompt),
      schema: outputSchema,
      schemaName: "repository_architecture",
      reasoningEffort,
      signal,
    });
  }
  const client = createClient(provider, resolveApiKey(provider, apiKey));
  const stream = await client.responses
    .create(
      {
        model,
        ...(provider === "openai"
          ? {
              service_tier: getGenerationServiceTier({
                provider,
                model,
                apiKey,
              }),
            }
          : {}),
        stream: true,
        ...buildPrompt({ provider, model, systemPrompt, userPrompt }),
        ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
        ...(outputSchema ||
        (textVerbosity && supportsTextVerbosity(provider, model))
          ? {
              text: {
                ...(outputSchema
                  ? {
                      format: zodTextFormat(
                        outputSchema,
                        "repository_architecture",
                      ),
                    }
                  : {}),
                ...(textVerbosity && supportsTextVerbosity(provider, model)
                  ? { verbosity: textVerbosity }
                  : {}),
              },
            }
          : {}),
      },
      buildRequestOptions({ provider, signal, clientRequestId }),
    )
    .catch(rethrowAsUpstreamProviderError);

  let usageSettled = false;
  let resolveUsage!: (usage: GenerationTokenUsage | null) => void;
  const usagePromise = new Promise<GenerationTokenUsage | null>((resolve) => {
    resolveUsage = resolve;
  });

  async function* outputStream(): AsyncGenerator<string, void, void> {
    let responseId: string | undefined;
    let finalUsage: GenerationTokenUsage | null = null;
    let completed = false;

    try {
      for await (const event of stream) {
        const response = "response" in event ? event.response : undefined;
        if (response?.id) {
          responseId = response.id;
        }

        if (event.type === "response.output_text.delta") {
          if (event.delta) {
            yield event.delta;
          }
          continue;
        }

        if (event.type === "response.completed") {
          completed = true;
          finalUsage = normalizeGenerationUsage(
            event.response.usage,
            event.response.service_tier,
          );
          continue;
        }

        if (event.type === "response.failed") {
          throw new Error(getResponseFailureMessage(event.response));
        }

        if (event.type === "response.incomplete") {
          throw new Error(getResponseFailureMessage(event.response));
        }

        if (event.type === "error") {
          const message = event.message ?? "OpenAI stream failed.";
          throw new Error(message);
        }
      }

      if (!completed) {
        throw new Error("OpenAI stream ended before response.completed.");
      }

      if (!finalUsage) {
        try {
          finalUsage = await retrieveUsageFromResponseId(
            client,
            provider,
            responseId,
            signal,
            clientRequestId ? `${clientRequestId}:usage` : undefined,
          );
        } catch {
          finalUsage = null;
        }
      }

      usageSettled = true;
      resolveUsage(finalUsage);
    } catch (error) {
      resolveUsage(null);
      usageSettled = true;
      rethrowAsUpstreamProviderError(error);
    } finally {
      // Covers the generator being returned early (a consumer that stops
      // iterating), which resolves neither branch above.
      if (!usageSettled) {
        resolveUsage(null);
      }
    }
  }

  return {
    stream: outputStream(),
    usagePromise,
  };
}

interface CountInputTokensParams {
  provider: AIProvider;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey?: string;
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  clientRequestId?: string;
}

export async function countInputTokens({
  provider,
  model,
  systemPrompt,
  userPrompt,
  apiKey,
  reasoningEffort,
  signal,
  clientRequestId,
}: CountInputTokensParams): Promise<number> {
  const client = createClient(provider, resolveApiKey(provider, apiKey));

  const response = await client.responses.inputTokens
    .count(
      {
        model,
        input: buildMessages(systemPrompt, userPrompt),
        ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
      },
      buildRequestOptions({ provider, signal, clientRequestId }),
    )
    .catch(rethrowAsUpstreamProviderError);

  return response.input_tokens;
}

export async function generateStructuredOutput<T>({
  provider,
  model,
  systemPrompt,
  userPrompt,
  schema,
  schemaName,
  apiKey,
  reasoningEffort,
  textVerbosity,
  signal,
  clientRequestId,
}: StructuredCompletionParams<T>): Promise<{
  output: T;
  rawText: string;
  usage: GenerationTokenUsage | null;
}> {
  if (provider === "bedrock" || provider === "sarvam") {
    const { stream, usagePromise } = streamChatProvider(provider, {
      apiKey: resolveApiKey(provider),
      model,
      systemPrompt: wellFormedText(systemPrompt),
      userPrompt: wellFormedText(userPrompt),
      schema,
      schemaName,
      reasoningEffort,
      signal,
    });
    let rawText = "";
    for await (const chunk of stream) rawText += chunk;
    return {
      output: schema.parse(JSON.parse(rawText)),
      rawText,
      usage: await usagePromise,
    };
  }
  const client = createClient(provider, resolveApiKey(provider, apiKey));

  try {
    const response = await client.responses.parse(
      {
        model,
        ...(provider === "openai"
          ? {
              service_tier: getGenerationServiceTier({
                provider,
                model,
                apiKey,
              }),
            }
          : {}),
        ...buildPrompt({ provider, model, systemPrompt, userPrompt }),
        text: {
          format: zodTextFormat(schema, schemaName),
          ...(textVerbosity && supportsTextVerbosity(provider, model)
            ? { verbosity: textVerbosity }
            : {}),
        },
        ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
      },
      buildRequestOptions({ provider, signal, clientRequestId }),
    );

    if (!response.output_parsed) {
      throw new Error(NO_PARSED_STRUCTURED_PAYLOAD_ERROR);
    }

    const rawText =
      response.output_text?.trim() ||
      JSON.stringify(response.output_parsed, null, 2);

    return {
      output: response.output_parsed,
      rawText,
      usage: normalizeGenerationUsage(response.usage, response.service_tier),
    };
  } catch (error) {
    if (provider === "openrouter" && isStructuredOutputRejection(error)) {
      const message =
        error instanceof Error
          ? error.message
          : "Structured output request failed.";
      throw new UpstreamProviderError(
        `OpenRouter model does not support the required structured graph output: ${message}`,
        { cause: error },
      );
    }
    // Everything else keeps its own identity: aborts and the route deadline
    // propagate unchanged (see rethrowAsUpstreamProviderError), and other API
    // failures surface as plain upstream provider errors.
    rethrowAsUpstreamProviderError(error);
  }
}
