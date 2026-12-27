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

  it("adds up the video charges on every page of Stripe's list", async () => {
    const redis = globalThis.fetch;
    const asked: string[] = [];
    const charge = (id: string, more: object = {}) => ({
      id,
      paid: true,
      status: "succeeded",
      amount: 300,
      amount_refunded: 0,
      created: now / 1000 - 3 * 86_400,
      currency: "usd",
      description: "Explainer video",
      ...more,
    });
    globalThis.fetch = (async (input: string, init: RequestInit) => {
      if (!input.startsWith("https://api.stripe.com/"))
        return redis(input, init);
      asked.push(input);
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer key");
      const second = new URL(input).searchParams.has("starting_after");
      return Response.json(
        second
          ? {
              data: [
                charge("c", { created: now / 1000 - 60 }),
                charge("d", { description: "Sponsor", amount: 90_000 }),
                charge("e", { status: "failed", paid: false }),
              ],
              has_more: false,
            }
          : {
              data: [charge("a"), charge("b", { amount_refunded: 300 })],
              has_more: true,
            },
      );
    }) as unknown as typeof fetch;
    (
      money as unknown as { secrets: { STRIPE_SECRET_KEY?: string } }
    ).secrets.STRIPE_SECRET_KEY = "key";

    expect((await money.read(now)).sales).toEqual({
      paid: 3,
      grossUsd: 9,
      refunded: 1,
      refundedUsd: 3,
      today: 1,
    });
    const since = now / 1000 - 30 * 86_400;
    expect(asked).toEqual([
      `https://api.stripe.com/v1/charges?limit=100&created%5Bgte%5D=${since}`,
      `https://api.stripe.com/v1/charges?limit=100&created%5Bgte%5D=${since}&starting_after=b`,
    ]);
  });

  it("counts the rest when a video's artifact is gone", async () => {
    fails = { "b/two": "NoSuchKey" };
    expect((await money.read(now)).today).toEqual({ videos: 1, voiceUsd: 0.5 });
  });
});
