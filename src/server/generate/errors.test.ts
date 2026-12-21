import { describe, expect, it } from "vitest";

import {
  isOpenAiOutOfCredit,
  BYOK_UPSTREAM_ERROR_PREFIX,
  normalizeGenerationError,
  redactUpstreamProviderTextForSharedRecord,
  UpstreamProviderError,
} from "./errors";
import { REPOSITORY_TOO_LARGE_ERROR } from "./github";

const RATE_LIMIT_MESSAGE =
  "Rate limit reached for gpt-5.6-terra in organization org-abc123def on tokens per min (TPM): Limit 30000.";

describe("normalizeGenerationError", () => {
  it("passes the repository size error through with its own code", () => {
    expect(
      normalizeGenerationError({
        provider: "openai",
        message: REPOSITORY_TOO_LARGE_ERROR,
      }),
    ).toEqual({
      message: REPOSITORY_TOO_LARGE_ERROR,
      errorCode: "TOKEN_LIMIT_EXCEEDED",
    });
  });

  it("replaces a default-key quota exhaustion with the bring-your-own-key message", () => {
    const normalized = normalizeGenerationError({
      provider: "openai",
      message: "429 You exceeded your current quota, please check your billing",
    });

    expect(normalized.errorCode).toBe("DEFAULT_OPENAI_KEY_QUOTA_EXHAUSTED");
    expect(normalized.message).toContain("temporarily unavailable");
  });

  it("says the default key is out of credit when Meta refuses for billing", () => {
    const normalized = normalizeGenerationError({
      provider: "meta",
      message:
        "402 Billing verification failed. Billing Issue. To use this API key, your team needs to resolve a billing issue first.",
    });

    expect(normalized.errorCode).toBe("DEFAULT_META_KEY_BILLING");
    expect(normalized.message).toContain("temporarily unavailable");
    expect(normalized.message).not.toContain("team");
  });

  it.each([
    [{ code: "credit_balance_exhausted" }, true],
    [{ code: "project_spend_limit_exceeded" }, true],
    [{ code: "anything", type: "insufficient_quota" }, true],
    [{ code: "rate_limit_exceeded", type: "tokens" }, false],
    [{ code: "slow_down", type: "rate_limit_error" }, false],
    [undefined, false],
  ])("tells an empty OpenAI account from a rate limit: %o", (cause, empty) => {
    const error = new UpstreamProviderError("429 refused", { cause });
    expect(isOpenAiOutOfCredit(error)).toBe(empty);
    expect(
      normalizeGenerationError({
        provider: "openai",
        message: error.message,
        error,
      }).errorCode,
    ).toBe(empty ? "DEFAULT_OPENAI_KEY_QUOTA_EXHAUSTED" : "STREAM_FAILED");
  });

  it("keeps quota exhaustion verbatim when the caller supplied the key", () => {
    const message = "insufficient_quota: your account is out of credits";
    const normalized = normalizeGenerationError({
      provider: "openai",
      apiKey: "sk-caller-key",
      message,
    });

    expect(normalized).toEqual({ message, errorCode: "STREAM_FAILED" });
  });

  it("redacts provider text billed to the server's own key", () => {
    const normalized = normalizeGenerationError({
      provider: "openai",
      message: RATE_LIMIT_MESSAGE,
      error: new UpstreamProviderError(RATE_LIMIT_MESSAGE),
    });

    expect(normalized.errorCode).toBe("STREAM_FAILED");
    expect(normalized.message).not.toContain("org-abc123def");
    expect(normalized.message).toBe(
      "The AI provider returned an error while generating this diagram. Please retry.",
    );
  });

  it("shows provider text to a caller using their own key, tagged for the persistence boundary", () => {
    const normalized = normalizeGenerationError({
      provider: "openai",
      apiKey: "sk-caller-key",
      message: RATE_LIMIT_MESSAGE,
      error: new UpstreamProviderError(RATE_LIMIT_MESSAGE),
    });

    expect(normalized.message).toBe(
      `${BYOK_UPSTREAM_ERROR_PREFIX}${RATE_LIMIT_MESSAGE}`,
    );
    expect(normalized.message).toContain(RATE_LIMIT_MESSAGE);
  });

  it("treats a whitespace-only key as no key at all", () => {
    const normalized = normalizeGenerationError({
      provider: "openai",
      apiKey: "   ",
      message: RATE_LIMIT_MESSAGE,
      error: new UpstreamProviderError(RATE_LIMIT_MESSAGE),
    });

    expect(normalized.message).not.toContain("org-abc123def");
  });

  it("keeps app-authored errors verbatim on the server's own key", () => {
    // Only provider-originated failures are marked, so the app's own messages
    // stay actionable instead of collapsing into the generic text.
    const message = "Repository not found.";
    const normalized = normalizeGenerationError({
      provider: "openai",
      message,
      error: new Error(message),
    });

    expect(normalized.errorCode).toBe("REPOSITORY_NOT_FOUND");
    expect(normalized.message).toContain("GitHub access");
  });
});

describe("redactUpstreamProviderTextForSharedRecord", () => {
  it("keeps raw BYOK provider text out of the shared record", () => {
    // A BYOK caller sees their own provider error live over SSE, but the same
    // message flows into the shared failure record read by later visitors.
    const { message } = normalizeGenerationError({
      provider: "openai",
      apiKey: "sk-caller-key",
      message: RATE_LIMIT_MESSAGE,
      error: new UpstreamProviderError(RATE_LIMIT_MESSAGE),
    });

    const persisted = redactUpstreamProviderTextForSharedRecord(message);

    expect(persisted).not.toContain("org-abc123def");
    expect(persisted).toBe(
      "The AI provider returned an error while generating this diagram. Please retry.",
    );
  });

  it("passes app-authored messages and undefined through untouched", () => {
    expect(
      redactUpstreamProviderTextForSharedRecord("Graph validation failed."),
    ).toBe("Graph validation failed.");
    expect(
      redactUpstreamProviderTextForSharedRecord(undefined),
    ).toBeUndefined();
  });
});
