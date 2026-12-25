import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Money } from "./money";

/** The costs, from an R2 that can lose an artifact or stop answering. */
describe("Money", () => {
  const realFetch = globalThis.fetch;
  const now = Date.parse("2026-12-20T15:00:00Z");
  const createdAt = "2026-12-20T14:00:00Z";
  let dir: string;
  let money: Money;
  let fails: Record<string, string>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gd-money-test-"));
    fails = {};
    const index = {
      "a/one": JSON.stringify({ createdAt }),
      "b/two": JSON.stringify({ createdAt }),
    };
    globalThis.fetch = (async (_: string, init: RequestInit) => {
      const [command] = JSON.parse(init.body as string) as [string];
      return Response.json({
        result: command === "GET" ? "1" : Object.entries(index).flat(),
      });
    }) as unknown as typeof fetch;
    money = new Money(
      {
        UPSTASH_REDIS_REST_URL: "http://redis.test",
        UPSTASH_REDIS_REST_TOKEN: "",
        R2_ACCOUNT_ID: "",
        R2_ACCESS_KEY_ID: "",
        R2_SECRET_ACCESS_KEY: "",
        R2_PUBLIC_BUCKET: "",
      },
      dir,
    );
    (money as unknown as { r2: unknown }).r2 = {
      file: (key: string) => ({
        json: async () => {
          const code = Object.entries(fails).find(([r]) =>
            key.includes(r),
          )?.[1];
          if (code) throw Object.assign(new Error(code), { code });
          return {
            createdAt,
            stats: { plannerCostUsd: 0.1, voiceCostUsd: 0.5 },
          };
        },
      }),
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  });

  it("fails rather than leaving out a video whose cost it could not read", async () => {
    fails = { "b/two": "InvalidAccessKeyId" };
    await expect(money.read(now)).rejects.toThrow("b/two");
    fails = {};
    expect((await money.read(now)).today).toEqual({ videos: 2, voiceUsd: 1 });
  });

  it("counts the rest when a video's artifact is gone", async () => {
    fails = { "b/two": "NoSuchKey" };
    expect((await money.read(now)).today).toEqual({ videos: 1, voiceUsd: 0.5 });
  });
});
