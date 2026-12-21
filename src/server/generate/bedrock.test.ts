import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { UpstreamProviderError } from "~/server/generate/errors";
import { streamCompletion } from "~/server/generate/openai";

function sse(...chunks: unknown[]) {
  const body = [...chunks.map((chunk) => JSON.stringify(chunk)), "[DONE]"]
    .map((data) => `data: ${data}\n\n`)
    .join("");
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

const text = (content: string, finish_reason: string | null = null) => ({
  choices: [{ index: 0, delta: { content }, finish_reason }],
});

async function draw() {
  const { stream, usagePromise } = await streamCompletion({
    provider: "bedrock",
    model: "qwen.qwen3-coder-480b-a35b-instruct",
    systemPrompt: "instructions",
    userPrompt: "repository",
    outputSchema: z.object({ ok: z.boolean() }),
  });
  let output = "";
  for await (const chunk of stream) output += chunk;
  return { output, usage: await usagePromise };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("diagrams on Amazon Bedrock", () => {
  it("streams an answer held to the schema, with its usage", async () => {
    vi.stubEnv("BEDROCK_API_KEY", "aws-key");
    const fetchMock = vi.fn<typeof fetch>(async () =>
      sse(text('{"ok":'), text("true}", "stop"), {
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(draw()).resolves.toEqual({
      output: '{"ok":true}',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://bedrock-mantle.us-east-1.api.aws/v1/chat/completions",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer aws-key",
    );
    expect(JSON.parse(init?.body as string)).toMatchObject({
      response_format: { type: "json_schema" },
    });
  });

  it("fails an answer that was cut off", async () => {
    vi.stubEnv("BEDROCK_API_KEY", "aws-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => sse(text('{"ok":', "length"))),
    );
    await expect(draw()).rejects.toThrow(UpstreamProviderError);
  });
});
