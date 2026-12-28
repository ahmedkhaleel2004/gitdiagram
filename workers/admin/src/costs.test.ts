import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Costs, sarvamLeft, splitLuna, type CostDay } from "./costs";

const day = (date: string, more: Partial<CostDay> = {}): CostDay => ({
  date,
  openaiUsd: 0,
  luna: 0,
  lunaTokens: 0,
  sarvam: null,
  ...more,
});

describe("splitLuna", () => {
  it("counts every diagram as free when OpenAI billed nothing", () => {
    expect(
      splitLuna(day("2026-12-25", { luna: 4_062, lunaTokens: 11_000_000 })),
    ).toEqual({ free: 4_062, billed: 0 });
  });

  it("splits a billed day by the share of its tokens that were free", () => {
    expect(
      splitLuna(
        day("2026-12-18", {
          luna: 5_000,
          lunaTokens: 50_000_000,
          openaiUsd: 7,
        }),
      ),
    ).toEqual({ free: 1_000, billed: 4_000 });
  });
});

describe("sarvamLeft", () => {
  it("takes off what was spent after the balance was read, and no more", () => {
    const days = {
      "2026-12-24": day("2026-12-24", { sarvam: { diagrams: 9, usd: 100 } }),
      "2026-12-25": day("2026-12-25", { sarvam: { diagrams: 9, usd: 3 } }),
      "2026-12-26": day("2026-12-26", { sarvam: { diagrams: 9, usd: 1 } }),
    };
    const balance = {
      rupees: 10_000,
      at: Date.parse("2026-12-25T12:00:00Z"),
      dayUsdThen: 2,
    };
    // $1 later on the 25th, $1 on the 26th and $3 of back-fill, at 92.6 rupees.
    expect(sarvamLeft(balance, days, 3)).toBeCloseTo(10_000 - 5 * 92.6);
  });
});

describe("Costs", () => {
  const realFetch = globalThis.fetch;
  const now = Date.parse("2026-12-26T15:00:00Z");
  const at = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;
  let home: string;
  let logsFail: boolean;
  let costs: Costs;

  beforeEach(() => {
    logsFail = false;
    home = mkdtempSync(join(tmpdir(), "gd-costs-test-"));
    const watch = join(home, ".local/share/gitdiagram-openai-balance");
    mkdirSync(watch, { recursive: true });
    writeFileSync(
      join(watch, "watch.log"),
      '{"at":"2026-12-26T14:45:00Z","leftUsd":31.3}\nTry 1: timed out\n',
    );
    for (const name of ["openai-admin-key", "cloudflare-api-token"])
      writeFileSync(join(home, name), "key");
    // A reading that is still fresh, so no script is run.
    writeFileSync(
      join(home, "diagram-costs.json"),
      JSON.stringify({ cloudflare: { monthUsd: 440, at: now - 1_000 } }),
    );
    globalThis.fetch = (async (url: string) => {
      if (url.includes("/costs?"))
        return Response.json({
          data: [
            {
              start_time: at("2026-12-20"),
              results: [
                { line_item: "gpt-6-luna, output", amount: { value: "6" } },
                { line_item: "gpt-6.2-sol, output", amount: { value: "50" } },
              ],
            },
            { start_time: at("2026-12-25"), results: [] },
          ],
        });
      if (url.includes("/usage/"))
        return Response.json({
          data: [
            {
              start_time: at("2026-12-25"),
              results: [
                {
                  model: "gpt-6-luna",
                  input_tokens: 8_000_000,
                  output_tokens: 1_500_000,
                  num_model_requests: 4_000,
                },
              ],
            },
          ],
        });
      if (url.includes("cloudflare.com"))
        return logsFail
          ? new Response("no", { status: 500 })
          : Response.json({
              success: true,
              result: {
                calculations: [
                  { alias: "diagrams", aggregates: [{ value: 2_000 }] },
                  { alias: "usd", aggregates: [{ value: 1 }] },
                ],
              },
            });
      return Response.json({ result: "9000000" });
    }) as unknown as typeof fetch;
    costs = new Costs(
      {
        UPSTASH_REDIS_REST_URL: "http://redis.test",
        UPSTASH_REDIS_REST_TOKEN: "",
      },
      home,
      home,
      home,
    );
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    rmSync(home, { recursive: true, force: true });
  });

  it("adds up a day from OpenAI's bill and Sarvam's runs", async () => {
    const view = await costs.read(now);
    expect(view.unread).toEqual([]);
    expect(view.beforeUsd).toBe(3); // The 20th's $6 and the 21st's nothing.
    expect(view.freeTokens?.used).toBe(9_000_000);
    expect(view.openai?.leftUsd).toBe(31.3);
    expect(view.days.find((d) => d.date === "2026-12-25")).toMatchObject({
      openaiUsd: 0,
      free: 4_000,
      billed: 0,
      sarvam: { diagrams: 2_000, usd: 1 },
    });
  });

  it("names what it could not read and keeps the days it has", async () => {
    await costs.read(now);
    logsFail = true;
    const view = await costs.read(now);
    expect(view.unread).toEqual(["Sarvam's runs"]);
    expect(view.days.at(-1)?.sarvam?.usd).toBe(1);
  });

  it("keeps a balance typed in, less what is spent after it", async () => {
    await costs.setSarvamBalance(99_000, now);
    const { sarvam } = await costs.read(now);
    expect(sarvam?.leftInr).toBe(99_000);
    // 99,000 rupees is $1,069, at $1 a day.
    expect(sarvam?.days).toBe(1_069);
  });
});
