import { afterEach, describe, expect, it, vi } from "vitest";

const {
  checkQuotaInUpstash,
  commitQuotaUsageInUpstash,
  markQuotaReservationStartedInUpstash,
  readControls,
} = vi.hoisted(() => ({
  checkQuotaInUpstash: vi.fn(),
  commitQuotaUsageInUpstash: vi.fn(),
  markQuotaReservationStartedInUpstash: vi.fn(),
  readControls: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("~/server/admin/controls", () => ({ readControls }));
vi.mock("~/server/storage/quota-store", () => ({
  checkQuotaInUpstash,
  commitQuotaUsageInUpstash,
  markQuotaReservationStartedInUpstash,
}));

import {
  admitComplimentaryQuota,
  buildComplimentaryAdmissionTokens,
  buildComplimentaryStageTokenEstimate,
  finalizeComplimentaryQuota,
  getComplimentaryDailyLimitTokens,
  markComplimentaryQuotaStarted,
  modelMatchesComplimentaryFamily,
  getFreeFirstLimitTokens,
  mayUseFreeTokensFirst,
  readComplimentaryMode,
  shouldApplyComplimentaryGate,
} from "~/server/generate/complimentary-gate";

describe("complimentary gate", () => {
  afterEach(() => {
    delete process.env.OPENAI_COMPLIMENTARY_GATE_ENABLED;
    delete process.env.OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS;
    delete process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY;
    vi.clearAllMocks();
  });

  it("reads a positive daily token limit, else the default", () => {
    expect(getComplimentaryDailyLimitTokens()).toBe(10_000_000);
    for (const value of ["0", "-5", "abc", " "]) {
      process.env.OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS = value;
      expect(getComplimentaryDailyLimitTokens()).toBe(10_000_000);
    }
    process.env.OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS = " 500 ";
    expect(getComplimentaryDailyLimitTokens()).toBe(500);
  });

  it("applies only to the default OpenAI key when enabled", () => {
    const applies = (params: {
      enabled: boolean;
      provider: "openai" | "openrouter";
      apiKey?: string;
    }) => shouldApplyComplimentaryGate(params);
    expect(applies({ enabled: true, provider: "openai" })).toBe(true);
    expect(
      applies({ enabled: true, provider: "openai", apiKey: "sk-user" }),
    ).toBe(false);
    expect(applies({ enabled: true, provider: "openrouter" })).toBe(false);
    expect(applies({ enabled: false, provider: "openai" })).toBe(false);
  });

  it("is on when the deployment or the live switch says so", async () => {
    readControls.mockResolvedValue({ freeDiagramsOnly: false });
    expect(await readComplimentaryMode()).toBe(false);

    readControls.mockResolvedValue({ freeDiagramsOnly: true });
    expect(await readComplimentaryMode()).toBe(true);

    readControls.mockResolvedValue({ freeDiagramsOnly: false });
    process.env.OPENAI_COMPLIMENTARY_GATE_ENABLED = "true";
    expect(await readComplimentaryMode()).toBe(true);
  });

  it("matches the complimentary family by resolved pricing model", () => {
    process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY = "gpt-5.6-terra";

    expect(modelMatchesComplimentaryFamily("gpt-5.6-terra-2026-07-09")).toBe(
      true,
    );
    expect(modelMatchesComplimentaryFamily("gpt-5.4")).toBe(false);
    expect(modelMatchesComplimentaryFamily("not-a-real-model")).toBe(false);
  });

  it("admits the new default family if the managed quota gate is enabled", () => {
    delete process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY;
    expect(modelMatchesComplimentaryFamily("gpt-6-luna")).toBe(true);
    expect(modelMatchesComplimentaryFamily("gpt-6-luna-2026-09-22")).toBe(true);
    expect(modelMatchesComplimentaryFamily("gpt-5.6-luna")).toBe(false);
  });

  it("normalizes the configured complimentary family before matching", () => {
    process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY = "gpt-5.6-terra-2026-07-09";

    expect(modelMatchesComplimentaryFamily("gpt-5.6-terra")).toBe(true);
  });

  it("uses repair-static input only for graph retry admission estimates", () => {
    const estimate = {
      explanationInputTokens: 100,
      graphStaticInputTokens: 200,
      graphRepairStaticInputTokens: 300,
    };

    expect(buildComplimentaryAdmissionTokens(estimate)).toBe(66_900);
    expect(
      buildComplimentaryStageTokenEstimate(estimate, { stage: "explanation" }),
    ).toBe(8_100);
    expect(
      buildComplimentaryStageTokenEstimate(estimate, {
        stage: "graph",
        attempt: 1,
      }),
    ).toBe(14_200);
    expect(
      buildComplimentaryStageTokenEstimate(estimate, {
        stage: "graph",
        attempt: 2,
      }),
    ).toBe(22_300);
  });

  it("leaves 5% of the day's free tokens when Luna goes first", () => {
    delete process.env.OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS;
    expect(getFreeFirstLimitTokens()).toBe(9_500_000);
  });

  it("puts Luna first for public diagrams bound for Sarvam only", () => {
    delete process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY;
    process.env.OPENAI_API_KEY = "test-key";
    const may = (provider: "sarvam" | "openai" | "meta", isPrivate = false) =>
      mayUseFreeTokensFirst({ provider, isPrivate });
    expect(may("sarvam")).toBe(true);
    expect(may("sarvam", true)).toBe(false);
    expect(may("openai")).toBe(false);
    expect(may("meta")).toBe(false);
    process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY = "gpt-5.6-terra";
    expect(may("sarvam")).toBe(false);
    delete process.env.OPENAI_COMPLIMENTARY_MODEL_FAMILY;
    delete process.env.OPENAI_API_KEY;
    expect(may("sarvam")).toBe(false);
  });

  it("counts a run without limiting it", async () => {
    checkQuotaInUpstash.mockResolvedValue({
      admitted: true,
      usage: { usedTokens: 0 },
    });
    await admitComplimentaryQuota({
      model: "gpt-6-luna",
      requestedTokens: 1,
      tokenLimit: Infinity,
    });
    // Infinity would reach the store as null.
    expect(checkQuotaInUpstash).toHaveBeenLastCalledWith(
      expect.objectContaining({ tokenLimit: Number.MAX_SAFE_INTEGER }),
    );
  });

  it("returns a denial payload with the next UTC reset time", async () => {
    checkQuotaInUpstash.mockResolvedValue({
      admitted: false,
      usage: { usedTokens: 9_000_000 },
    });

    const result = await admitComplimentaryQuota({
      model: "gpt-5.6-luna",
      requestedTokens: 82_700,
      now: new Date("2026-03-28T12:34:56.000Z"),
    });

    expect(result).toEqual({
      admitted: false,
      message:
        "GitDiagram's free daily OpenAI capacity is used up for now. I'm a solo student engineer running this free and open source, so please try again after 00:00 UTC or use your own OpenAI API key.",
      quotaResetAt: "2026-03-29T00:00:00.000Z",
    });
    expect(checkQuotaInUpstash).toHaveBeenCalledWith({
      quotaDateUtc: "2026-03-28",
      quotaBucket: "openai-complimentary-small-models",
      requestedTokens: 82_700,
      tokenLimit: 10_000_000,
      reservationId: expect.any(String),
    });
  });

  it("finalizes exact committed usage against Upstash", async () => {
    commitQuotaUsageInUpstash.mockResolvedValue({
      usedTokens: 345,
    });

    await finalizeComplimentaryQuota({
      reservation: {
        reservationId: "reservation-a",
        quotaBucket: "openai-complimentary-small-models",
        quotaDateUtc: "2026-03-28",
        quotaResetAt: "2026-03-29T00:00:00.000Z",
        reservedTokens: 1_000,
      },
      committedTokens: 345,
    });

    expect(commitQuotaUsageInUpstash).toHaveBeenCalledWith({
      quotaDateUtc: "2026-03-28",
      quotaBucket: "openai-complimentary-small-models",
      committedTokens: 345,
      reservationId: "reservation-a",
    });
  });

  it("marks a reservation before the first provider request", async () => {
    markQuotaReservationStartedInUpstash.mockResolvedValue(undefined);
    const reservation = {
      reservationId: "reservation-a",
      quotaBucket: "openai-complimentary-small-models",
      quotaDateUtc: "2026-03-28",
      quotaResetAt: "2026-03-29T00:00:00.000Z",
      reservedTokens: 1_000,
    };

    await markComplimentaryQuotaStarted(reservation);

    expect(markQuotaReservationStartedInUpstash).toHaveBeenCalledWith({
      quotaDateUtc: "2026-03-28",
      quotaBucket: "openai-complimentary-small-models",
      reservationId: "reservation-a",
    });
  });

  it("routes quota operations through Upstash", async () => {
    checkQuotaInUpstash.mockResolvedValue({
      admitted: true,
      usage: { usedTokens: 1_000 },
    });
    commitQuotaUsageInUpstash.mockResolvedValue({
      usedTokens: 1_345,
    });

    const reservation = await admitComplimentaryQuota({
      model: "gpt-5.6-luna",
      requestedTokens: 1_000,
      now: new Date("2026-03-28T12:34:56.000Z"),
    });

    expect(checkQuotaInUpstash).toHaveBeenCalledWith({
      quotaDateUtc: "2026-03-28",
      quotaBucket: "openai-complimentary-small-models",
      requestedTokens: 1_000,
      tokenLimit: 10_000_000,
      reservationId: expect.any(String),
    });
    expect(reservation.admitted).toBe(true);

    if (!reservation.admitted) {
      throw new Error("expected admitted reservation");
    }

    expect(reservation.reservation.reservedTokens).toBe(1_000);
    expect(reservation.reservation.reservationId).toEqual(expect.any(String));

    await finalizeComplimentaryQuota({
      reservation: reservation.reservation,
      committedTokens: 345,
    });

    expect(commitQuotaUsageInUpstash).toHaveBeenCalledWith({
      quotaDateUtc: "2026-03-28",
      quotaBucket: "openai-complimentary-small-models",
      committedTokens: 345,
      reservationId: reservation.reservation.reservationId,
    });
  });

  it("safely retries an ambiguous finalization once", async () => {
    commitQuotaUsageInUpstash
      .mockRejectedValueOnce(new Error("request timed out"))
      .mockResolvedValueOnce({ usedTokens: 345 });

    await finalizeComplimentaryQuota({
      reservation: {
        reservationId: "reservation-a",
        quotaBucket: "openai-complimentary-small-models",
        quotaDateUtc: "2026-03-28",
        quotaResetAt: "2026-03-29T00:00:00.000Z",
        reservedTokens: 1_000,
      },
      committedTokens: 345,
    });

    expect(commitQuotaUsageInUpstash).toHaveBeenCalledTimes(2);
    expect(commitQuotaUsageInUpstash).toHaveBeenNthCalledWith(2, {
      quotaDateUtc: "2026-03-28",
      quotaBucket: "openai-complimentary-small-models",
      committedTokens: 345,
      reservationId: "reservation-a",
    });
  });
});
