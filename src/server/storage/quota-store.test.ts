import { beforeEach, describe, expect, it, vi } from "vitest";

const { upstashEval, upstashPipeline } = vi.hoisted(() => ({
  upstashEval: vi.fn(),
  upstashPipeline: vi.fn(),
}));

vi.mock("~/server/storage/upstash", () => ({
  upstashEval,
  upstashPipeline,
}));

import {
  buildQuotaKey,
  commitQuotaUsageInUpstash,
  reserveQuotaInUpstash,
} from "~/server/storage/quota-store";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildQuotaKey", () => {
  it("uses the shared complimentary group bucket for the daily key", () => {
    expect(
      buildQuotaKey("2026-03-30", "openai-complimentary-small-models"),
    ).toBe("quota:v2:2026-03-30:openai-complimentary-small-models");
  });

  const hold = (over: Partial<Parameters<typeof reserveQuotaInUpstash>[0]>) =>
    reserveQuotaInUpstash({
      quotaDateUtc: "2026-03-30",
      quotaBucket: "openai-complimentary-small-models",
      tokenLimit: 10_000_000,
      requestedTokens: 82_700,
      reservationId: "reservation-a",
      ...over,
    });

  it("holds the tokens and marks the run started in one request", async () => {
    upstashPipeline.mockResolvedValue([{ result: [1, 1_000] }, { result: 1 }]);

    await expect(hold({ nowMs: 1_774_000_000_000 })).resolves.toEqual({
      admitted: true,
      usage: { usedTokens: 1_000 },
    });

    const key = "quota:v2:2026-03-30:openai-complimentary-small-models";
    expect(upstashPipeline).toHaveBeenCalledExactlyOnceWith([
      [
        "EVAL",
        expect.stringContaining('reservation_field = "reservation:"'),
        2,
        key,
        `${key}:leases`,
        10_000_000,
        82_700,
        259_200,
        "reservation-a",
        1_774_000_000_000,
        360_000,
      ],
      [
        "EVAL",
        expect.stringContaining('"started:" .. reservation_id'),
        1,
        key,
        "reservation-a",
        259_200,
      ],
    ]);
    expect(upstashEval).not.toHaveBeenCalled();
  });

  it("stamps a lease deadline from the wall clock when no time is supplied", async () => {
    upstashPipeline.mockResolvedValue([{ result: [1, 0] }, { result: 1 }]);
    const before = Date.now();

    await hold({});

    const nowArg = upstashPipeline.mock.calls[0]?.[0][0][9] as number;
    expect(nowArg).toBeGreaterThanOrEqual(before);
    expect(nowArg).toBeLessThanOrEqual(Date.now());
  });

  it("refuses a hold past the limit, with nothing to mark", async () => {
    upstashPipeline.mockResolvedValue([
      { result: [0, 9_999_000] },
      { result: 0 },
    ]);
    await expect(hold({})).resolves.toEqual({
      admitted: false,
      usage: { usedTokens: 9_999_000 },
    });
  });

  it("rejects a hold that could not be marked started, or not be made", async () => {
    upstashPipeline.mockResolvedValueOnce([{ result: [1, 0] }, { result: 0 }]);
    await expect(hold({})).rejects.toThrow("expired before use");
    upstashPipeline.mockResolvedValueOnce([
      { error: "ERR nope" },
      { result: 0 },
    ]);
    await expect(hold({})).rejects.toThrow("ERR nope");
  });

  it("finalizes a reservation by identity so duplicate calls are idempotent", async () => {
    upstashEval.mockResolvedValue(1_345);

    await expect(
      commitQuotaUsageInUpstash({
        quotaDateUtc: "2026-03-30",
        quotaBucket: "openai-complimentary-small-models",
        committedTokens: 345,
        reservationId: "reservation-a",
      }),
    ).resolves.toEqual({ usedTokens: 1_345 });

    expect(upstashEval).toHaveBeenCalledWith(
      expect.objectContaining({
        args: [345, 259_200, "reservation-a"],
        keys: [
          "quota:v2:2026-03-30:openai-complimentary-small-models",
          "quota:v2:2026-03-30:openai-complimentary-small-models:leases",
        ],
        script: expect.stringContaining('HEXISTS", key, finalized_field'),
      }),
    );
  });
});
