import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { upstashPipeline } = vi.hoisted(() => ({ upstashPipeline: vi.fn() }));
vi.mock("~/server/storage/upstash", () => ({ upstashPipeline }));

import { hearOnWorkersAi } from "./workers-ai-words";

const CONTEXT = Symbol.for("__cloudflare-context__");
const word = { word: "Hi", start: 0, end: 0.4 };

describe("Workers AI timing", () => {
  const run = vi.fn();

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    (globalThis as Record<symbol, unknown>)[CONTEXT] = { env: { AI: { run } } };
    upstashPipeline.mockResolvedValue([{ result: 80 }, { result: 1 }]);
  });

  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[CONTEXT];
    vi.restoreAllMocks();
    run.mockReset();
  });

  it("asks turbo without conditioning on its own text", async () => {
    run.mockResolvedValue({ segments: [{ words: [word] }, {}] });
    await expect(hearOnWorkersAi(Buffer.from("mp3"), 80)).resolves.toEqual({
      words: [word],
      model: "@cf/openai/whisper-large-v3-turbo",
    });
    expect(run).toHaveBeenCalledWith("@cf/openai/whisper-large-v3-turbo", {
      audio: Buffer.from("mp3").toString("base64"),
      language: "en",
      condition_on_previous_text: false,
    });
  });

  it("asks the first Whisper when turbo fails or hears nothing", async () => {
    run
      .mockResolvedValueOnce({ segments: [] })
      .mockResolvedValueOnce({ words: [word] });
    await expect(
      hearOnWorkersAi(Buffer.from("mp3"), 80),
    ).resolves.toMatchObject({ model: "@cf/openai/whisper" });
  });

  it("never asks past the day's free allowance", async () => {
    upstashPipeline.mockResolvedValue([{ result: 10_201 }, { result: 1 }]);
    await expect(hearOnWorkersAi(Buffer.from("mp3"), 80)).rejects.toThrow(
      /free Workers AI allowance/,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("never asks when the day's use cannot be read", async () => {
    upstashPipeline.mockResolvedValue([{ error: "down" }]);
    await expect(hearOnWorkersAi(Buffer.from("mp3"), 80)).rejects.toThrow(
      /could not be read/,
    );
    expect(run).not.toHaveBeenCalled();
  });
});
