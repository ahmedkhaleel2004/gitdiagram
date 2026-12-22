import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";

import type { GenerationTokenUsage } from "~/features/diagram/cost";
import {
  streamChatCompletion,
  type ChatDiagramRequest,
} from "~/server/generate/chat-completions";

// Draws GitDiagram's own diagrams, paid from a Sarvam credit: private ones, and
// public ones once OpenAI's free tokens for the day are used. GPT-6 Luna is the
// backup (FIRST_MODEL_RETRY in generation-policy.ts).
const SARVAM_BASE_URL = "https://api.sarvam.ai/v2";
const REQUEST_TIMEOUT_MS = 60_000;
const SILENCE_MS = 6_000;
// An answer is about 800 tokens. One that never ends costs no more than this.
const MAX_ANSWER_TOKENS = 3_000;

/** One answer that follows `schema`, as text chunks. Returns its token usage. */
export function streamSarvam(
  params: ChatDiagramRequest,
): AsyncGenerator<string, GenerationTokenUsage | null, void> {
  // Plain fetch, not modelFetchOption: the relay behind that one refuses this
  // host, and any refusal here already ends in a Luna diagram.
  const client = new OpenAI({
    apiKey: params.apiKey,
    baseURL: SARVAM_BASE_URL,
    defaultHeaders: {
      Authorization: null,
      "api-subscription-key": params.apiKey,
    },
    maxRetries: 0,
    timeout: REQUEST_TIMEOUT_MS,
  });
  return streamChatCompletion({
    client,
    label: "Sarvam",
    signal: params.signal,
    silenceMs: SILENCE_MS,
    body: {
      model: params.model,
      max_tokens: MAX_ANSWER_TOKENS,
      // Thinking off: with it on, the answer runs out of room or takes 25 s.
      reasoning_effort: "none",
      messages: [
        { role: "system", content: params.systemPrompt },
        { role: "user", content: params.userPrompt },
      ],
      response_format: zodResponseFormat(params.schema, params.schemaName),
    },
  });
}
