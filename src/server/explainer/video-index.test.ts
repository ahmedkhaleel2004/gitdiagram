import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upstashCommand: vi.fn(),
  upstashEval: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/upstash", () => ({
  upstashCommand: mocks.upstashCommand,
  upstashEval: mocks.upstashEval,
}));

import { readVideoIndex } from "./video-index";

describe("readVideoIndex", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
