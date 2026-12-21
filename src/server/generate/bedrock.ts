import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ZodType } from "zod";

import type { GenerationTokenUsage } from "~/features/diagram/cost";
import { modelFetchOption } from "~/server/model-fetch";

// The backup for diagrams when GitDiagram's OpenAI credit runs out, paid from
// AWS credits. AWS refuses this account the OpenAI and newer Claude models;
// of the ones it allows, this was the closest to GPT-6 Luna
// (experiments/diagram-bedrock).
const BEDROCK_BASE_URL = "https://bedrock-mantle.us-east-1.api.aws/v1";
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 12_000;

// Without this it draws about two thirds of the parts Luna does.
const COVERAGE_REMINDER = `

Cover the whole repository. Before you answer, list every main folder and source file in the index and give each distinct responsibility its own node. A repository with more than about 30 source files needs 18 to 28 nodes, a smaller one 8 to 18. A diagram with too few nodes is a failed answer. Copy every path exactly from file_tree.`;

interface BedrockRequest {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  schema: ZodType;
  schemaName: string;
  signal?: AbortSignal;
}

/** One answer that follows `schema`, as text chunks. Returns its token usage. */
export async function* streamBedrock(
  params: BedrockRequest,
): AsyncGenerator<string, GenerationTokenUsage | null, void> {
  const client = new OpenAI({
    apiKey: params.apiKey,
    baseURL: BEDROCK_BASE_URL,
    maxRetries: 1,
    timeout: REQUEST_TIMEOUT_MS,
    ...modelFetchOption(),
  });
  const stream = await client.chat.completions.create(
    {
      model: params.model,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: MAX_OUTPUT_TOKENS,
      messages: [
        { role: "system", content: params.systemPrompt + COVERAGE_REMINDER },
        { role: "user", content: params.userPrompt },
      ],
      response_format: zodResponseFormat(params.schema, params.schemaName),
    },
    params.signal ? { signal: params.signal } : undefined,
  );

  let usage: GenerationTokenUsage | null = null;
  let finishReason: string | null = null;
  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    if (choice?.delta.content) yield choice.delta.content;
    finishReason = choice?.finish_reason ?? finishReason;
    if (chunk.usage) {
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
      };
    }
  }
  if (finishReason !== "stop") {
    throw new Error(
      `Bedrock response incomplete: ${finishReason ?? "stream ended early"}.`,
    );
  }
  return usage;
}
