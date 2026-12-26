import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  getJsonObject: vi.fn(),
  putJsonObject: vi.fn(),
  upstashCommand: vi.fn(),
  upstashEval: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/cloudflare-context", () => ({
  cloudflareContext: mocks.context,
}));
vi.mock("~/server/storage/r2", () => ({
  getJsonObject: mocks.getJsonObject,
  putJsonObject: mocks.putJsonObject,
}));
vi.mock("~/server/storage/upstash", () => ({
  upstashCommand: mocks.upstashCommand,
  upstashEval: mocks.upstashEval,
}));

import { readVideoIndex } from "./video-index";

describe("readVideoIndex", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("shares a complete gallery across workers and only fetches changed cards", async () => {
    vi.stubEnv("R2_PUBLIC_BUCKET", "public");
    mocks.context.mockReturnValue({ env: { R2_PUBLIC: {} } });
    const old = JSON.stringify({ repo: "old" });
    const fresh = JSON.stringify({ repo: "new" });
    mocks.getJsonObject.mockResolvedValueOnce(null);
    mocks.upstashCommand
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(["a/old", old]);
    expect((await readVideoIndex()).cards).toEqual([{ repo: "old" }]);
    const saved = mocks.putJsonObject.mock.calls[0]![2];
    mocks.getJsonObject.mockResolvedValue(saved);
    mocks.upstashCommand.mockResolvedValueOnce("1").mockResolvedValueOnce(null);
    expect((await readVideoIndex()).cards).toEqual([{ repo: "old" }]);
    expect(mocks.putJsonObject).toHaveBeenCalledTimes(1);
    mocks.upstashCommand
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce(["a/new"])
      .mockResolvedValueOnce([fresh]);
    expect((await readVideoIndex()).cards).toEqual([
      { repo: "old" },
      { repo: "new" },
    ]);
    expect(mocks.putJsonObject).toHaveBeenCalledTimes(2);
    expect(mocks.upstashCommand.mock.calls.map(([cmd]) => cmd[0])).toEqual([
      "GET",
      "GET",
      "HGETALL",
      "GET",
      "GET",
      "GET",
      "GET",
      "ZRANGEBYSCORE",
      "HMGET",
    ]);
  });

  it("never writes the public snapshot from a preview", async () => {
    vi.stubEnv("R2_PUBLIC_BUCKET", "public");
    mocks.context.mockReturnValue({
      env: { R2_PUBLIC: {}, PREVIEW_READ_ONLY: "1" },
    });
    mocks.getJsonObject.mockResolvedValue(null);
    mocks.upstashCommand
      .mockResolvedValueOnce("1")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([]);
    await readVideoIndex();
    expect(mocks.putJsonObject).not.toHaveBeenCalled();
  });

  it("reads READY_KEY strictly before HVALS so an in-progress index fill cannot appear complete", async () => {
    const calls: unknown[] = [];
    let resolveReady!: (value: string | null) => void;
    const readyPromise = new Promise<string | null>((resolve) => {
      resolveReady = resolve;
    });

    mocks.upstashCommand.mockImplementation((command: unknown[]) => {
      calls.push(command);
      if (command[0] === "GET") return readyPromise;
      return Promise.resolve([
        JSON.stringify({
          createdAt: "2026-09-24T12:00:00.000Z",
          owner: "vercel",
          repo: "next.js",
          title: "Next.js",
          opening: "Intro",
          durationSeconds: 60,
          stars: 130_000,
          language: "TypeScript",
        }),
      ]);
    });

    const reading = readVideoIndex();
    await Promise.resolve();

    // HVALS must not have been issued before GET READY_KEY settles.
    expect(calls).toEqual([["GET", "video:v1:index:ready"]]);

    resolveReady("1");
    const result = await reading;
    expect(calls).toEqual([
      ["GET", "video:v1:index:ready"],
      ["HVALS", "video:v1:index"],
    ]);
    expect(result.ready).toBe(true);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]?.repo).toBe("next.js");
  });
});
