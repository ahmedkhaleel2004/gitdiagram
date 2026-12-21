import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";

import type { GenerationTokenUsage } from "~/features/diagram/cost";
import {
  streamChatCompletion,
  type ChatDiagramRequest,
} from "~/server/generate/chat-completions";

// GitDiagram's own diagrams go here first, paid from a Sarvam credit, with
// GPT-6 Luna as the backup (SARVAM_RETRY in generation-policy.ts).
const SARVAM_BASE_URL = "https://api.sarvam.ai/v2";
const REQUEST_TIMEOUT_MS = 60_000;
// It starts thinking within about 2 s, even when it then thinks for long.
const SILENCE_MS = 6_000;

// It cannot stop thinking, and without this about a third of diagrams spent
// 10 s or more on it before their first words (at low effort, 2026-12-21).
const BREVITY_REMINDER = `

Think briefly: settle the components and arrows in a few short lines, then write the answer. Do not draft the JSON while thinking.`;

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
      reasoning_effort: params.reasoningEffort ?? "low",
      messages: [
        { role: "system", content: params.systemPrompt + BREVITY_REMINDER },
        { role: "user", content: params.userPrompt },
      ],
      response_format: zodResponseFormat(params.schema, params.schemaName),
    },
  });
}
