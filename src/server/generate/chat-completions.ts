import type OpenAI from "openai";
import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import type { CompletionUsage } from "openai/resources/completions";
import type { ZodType } from "zod";

import type { GenerationTokenUsage } from "~/features/diagram/cost";
import {
  IncompleteAnswerError,
  SilentModelError,
} from "~/server/generate/errors";
import { normalizeGenerationUsage } from "~/server/generate/pricing";

/** One diagram request to a provider that speaks chat completions. */
export interface ChatDiagramRequest {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  schema: ZodType;
  schemaName: string;
  reasoningEffort?: "low" | "medium" | "high";
  signal?: AbortSignal;
}

/** The answer as text chunks, without its thinking. Returns its token usage. */
export async function* streamChatCompletion(params: {
  client: OpenAI;
  label: string;
  body: Omit<ChatCompletionCreateParamsStreaming, "stream" | "stream_options">;
  signal?: AbortSignal;
  /** Give up when nothing at all, thinking included, arrives for this long. */
  silenceMs?: number;
}): AsyncGenerator<string, GenerationTokenUsage | null, void> {
  const silence = new AbortController();
  const listen = () =>
    params.silenceMs === undefined
      ? undefined
      : setTimeout(() => silence.abort(), params.silenceMs);
  let timer = listen();
  let usage: GenerationTokenUsage | null = null;
  let finishReason: string | null = null;
  try {
    const stream = await params.client.chat.completions.create(
      { ...params.body, stream: true, stream_options: { include_usage: true } },
      {
        signal: params.signal
          ? AbortSignal.any([params.signal, silence.signal])
          : silence.signal,
      },
    );
    for await (const chunk of stream) {
      // Stopped while the reader is busy: a slow visitor is not a silent model.
      clearTimeout(timer);
      const choice = chunk.choices[0];
      if (choice?.delta.content) yield choice.delta.content;
      finishReason = choice?.finish_reason ?? finishReason;
      if (chunk.usage) usage = readUsage(chunk.usage);
      timer = listen();
    }
  } catch (error) {
    if (!silence.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
  }
  // The SDK ends an aborted stream quietly instead of throwing.
  params.signal?.throwIfAborted();
  if (silence.signal.aborted)
    throw new SilentModelError(`${params.label} went silent.`);
  if (finishReason !== "stop") {
    throw new IncompleteAnswerError(
      `${params.label} response incomplete: ${finishReason ?? "stream ended early"}.`,
    );
  }
  return usage;
}

function readUsage(usage: CompletionUsage): GenerationTokenUsage | null {
  return normalizeGenerationUsage({
    input_tokens: usage.prompt_tokens,
    output_tokens: usage.completion_tokens,
    total_tokens: usage.total_tokens,
    input_tokens_details: {
      cached_tokens: usage.prompt_tokens_details?.cached_tokens,
    },
    output_tokens_details: {
      reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens,
    },
  });
}
