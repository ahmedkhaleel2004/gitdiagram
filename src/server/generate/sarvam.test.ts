import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { describeFallback } from "~/server/generate/fallback-reason";
import { streamCompletion } from "~/server/generate/openai";

const chunk = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const sse = (body: BodyInit) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });

async function draw() {
  const { stream, usagePromise } = await streamCompletion({
    provider: "sarvam",
    model: "deepseekv4.1-flash-1214",
    systemPrompt: "instructions",
    userPrompt: "repository",
    reasoningEffort: "low",
    outputSchema: z.object({ ok: z.boolean() }),
  });
  let output = "";
  for await (const text of stream) output += text;
  return { output, usage: await usagePromise };
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable(),
    (error: unknown) =>
      describeFallback({ from: "sarvam", timedOut: false, error }),
  );

beforeEach(() => vi.stubEnv("SARVAM_API_KEY", "sarvam-key"));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("diagrams on Sarvam", () => {
  it("streams the answer without its thinking, and reads its usage", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      sse(
        chunk({ reasoning_content: "hmm" }) +
          chunk({ content: '{"ok":' }) +
          chunk({ content: "true}" }, "stop") +
          `data: ${JSON.stringify({
            choices: [],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              total_tokens: 15,
              prompt_tokens_details: { cached_tokens: 4 },
              completion_tokens_details: { reasoning_tokens: 2 },
            },
          })}\n\ndata: [DONE]\n\n`,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(draw()).resolves.toEqual({
      output: '{"ok":true}',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cachedInputTokens: 4,
        reasoningTokens: 2,
      },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.sarvam.ai/v2/chat/completions");
    const headers = new Headers(init?.headers);
    expect(headers.get("api-subscription-key")).toBe("sarvam-key");
    expect(headers.has("authorization")).toBe(false);
    expect(JSON.parse(init?.body as string)).toMatchObject({
      model: "deepseekv4.1-flash-1214",
      reasoning_effort: "none",
      stream_options: { include_usage: true },
      response_format: { type: "json_schema", json_schema: { strict: true } },
    });
  });

  it.each([
    [402, "insufficient_quota_error", "out_of_credit"],
    [429, "rate_limit_exceeded_error", "rate_limited"],
    [503, "model_overloaded", "provider_error"],
  ])("asks once and names a %s", async (status, code, reason) => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { message: "refused", code } }, { status }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await failure(draw())).toEqual({ from: "sarvam", reason, status });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails an answer that was cut off", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => sse(chunk({ content: '{"ok":' }, "length"))),
    );
    expect(await failure(draw())).toEqual({
      from: "sarvam",
      reason: "cut_off",
    });
  });

  it("gives up after 6 s of silence, but not while it thinks", async () => {
    vi.useFakeTimers();
    let push!: (text: string) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_url, init) =>
        sse(
          new ReadableStream<Uint8Array>({
            start(controller) {
              push = (text) =>
                controller.enqueue(new TextEncoder().encode(text));
              init?.signal?.addEventListener("abort", () =>
                controller.error(new DOMException("Aborted", "AbortError")),
              );
            },
          }),
        ),
      ),
    );
    let ended = false;
    const result = failure(draw()).finally(() => (ended = true));
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      push(chunk({ reasoning_content: "still thinking" }));
    }
    await vi.advanceTimersByTimeAsync(5_900);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await result).toEqual({ from: "sarvam", reason: "stalled" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
