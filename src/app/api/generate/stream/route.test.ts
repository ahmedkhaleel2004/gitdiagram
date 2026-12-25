// @vitest-environment node
import { readingWorth } from "~/server/generate/repository-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ComplimentaryGate from "~/server/generate/complimentary-gate";
import type * as ModelConfig from "~/server/generate/model-config";
import type * as StreamFinalization from "~/server/generate/stream-finalization";
import { evaluate } from "../../../../../workers/state/src/scripts";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  admitQuota: vi.fn(),
  buildStageTokenEstimate: vi.fn(),
  clearFailureSummary: vi.fn(),
  estimateCost: vi.fn(),
  finalizeQuota: vi.fn(),
  finalizeStream: vi.fn(),
  generateStructuredOutput: vi.fn(),
  getGithubData: vi.fn(),
  getModel: vi.fn(),
  readComplimentaryMode: vi.fn(),
  mayUseFreeTokensFirst: vi.fn(() => false),
  readSettledFreeTokens: vi.fn(async (): Promise<unknown> => undefined),
  readControls: vi.fn(async () => ({ sarvamDiagrams: true })),
  shouldApplyComplimentaryGate: vi.fn(),
  persistAudit: vi.fn(),
  consumeInfrastructureRateLimit: vi.fn(),
  consumeRateLimit: vi.fn(),
  refundInfrastructureRateLimit: vi.fn(),
  refundRateLimit: vi.fn(),
  registerActiveGeneration: vi.fn(),
  resolveRequestCredentials: vi.fn(),
  saveDiagram: vi.fn(),
  startCancellationPolling: vi.fn(),
  stopCancellationPolling: vi.fn(),
  streamCompletion: vi.fn(),
  unregisterActiveGeneration: vi.fn(),
  writePublicPreview: vi.fn(),
  afterCallback: undefined as undefined | (() => Promise<void>),
  cancellationCallback: undefined as undefined | (() => void),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("~/server/admin/controls", () => ({
  readControls: mocks.readControls,
}));
vi.mock("~/server/admin/live-events", () => ({
  emitLiveEvent: vi.fn(async () => undefined),
  requestOrigin: vi.fn(() => ({})),
}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("~/server/browse-index-cache", () => ({
  revalidateBrowseIndexCache: vi.fn(),
}));
vi.mock("~/server/visibility/indexnow", () => ({
  notifyIndexNow: vi.fn(async () => undefined),
}));
vi.mock("~/server/diagram-layout/request", () => ({
  requestDiagramLayout: vi.fn(async () => undefined),
}));
vi.mock("~/server/storage/artifact-store", () => ({
  writePublicDiagramPreview: mocks.writePublicPreview,
}));
vi.mock("~/server/storage/diagram-state", () => ({
  clearSuccessfulDiagramFailureSummary: mocks.clearFailureSummary,
  persistTerminalSessionAudit: mocks.persistAudit,
  saveSuccessfulDiagramState: mocks.saveDiagram,
  updatePublicBrowseIndexForSuccessfulDiagram: vi.fn(),
}));
vi.mock("~/server/generate/complimentary-gate", () => ({
  admitComplimentaryQuota: mocks.admitQuota,
  buildComplimentaryAdmissionTokens: vi.fn(() => 10_000),
  buildComplimentaryStageTokenEstimate: mocks.buildStageTokenEstimate,
  finalizeComplimentaryQuota: mocks.finalizeQuota,
  getFreeFirstLimitTokens: vi.fn(() => 9_500_000),
  mayUseFreeTokensFirst: mocks.mayUseFreeTokensFirst,
  getComplimentaryDenialMessage: vi.fn(() => "Daily limit reached."),
  getComplimentaryModelMismatchMessage: vi.fn(() => "Model mismatch."),
  getComplimentaryProviderMismatchMessage: vi.fn(() => "Provider mismatch."),
  readComplimentaryMode: mocks.readComplimentaryMode,
  readSettledFreeTokens: mocks.readSettledFreeTokens,
  modelMatchesComplimentaryFamily: vi.fn(() => true),
  shouldApplyComplimentaryGate: mocks.shouldApplyComplimentaryGate,
}));
vi.mock("~/server/generate/stream-finalization", async (importOriginal) => {
  const actual = await importOriginal<typeof StreamFinalization>();
  mocks.finalizeStream.mockImplementation(actual.finalizeGenerationStream);
  return { ...actual, finalizeGenerationStream: mocks.finalizeStream };
});
vi.mock("~/server/generate/cost-estimate", () => ({
  estimateGenerationCost: mocks.estimateCost,
}));
vi.mock("~/server/generate/cancellation", () => ({
  registerActiveGeneration: mocks.registerActiveGeneration,
  startGenerationCancellationPolling: mocks.startCancellationPolling,
  unregisterActiveGeneration: mocks.unregisterActiveGeneration,
}));
vi.mock("~/server/generate/github", () => ({
  getGithubData: mocks.getGithubData,
  REPOSITORY_TOO_LARGE_ERROR:
    "Repository is too large for analysis. Try a smaller repo.",
}));
vi.mock("~/server/generate/model-config", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getModel: mocks.getModel,
  getGenerationProvider: vi.fn(() => "openai"),
  getProviderLabel: vi.fn(() => "OpenAI"),
  shouldUseExactInputTokenCount: vi.fn(() => true),
}));
vi.mock("~/server/generate/openai", () => ({
  estimateTokens: (text: string) => Math.ceil(text.length / 3) + 32,
  generateStructuredOutput: mocks.generateStructuredOutput,
  streamCompletion: mocks.streamCompletion,
}));
vi.mock("~/server/http/request-credentials", () => ({
  resolveRequestCredentials: mocks.resolveRequestCredentials,
}));
vi.mock("~/server/generate/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consumeGenerationInfrastructureRateLimit:
    mocks.consumeInfrastructureRateLimit,
  consumeGenerationRateLimit: mocks.consumeRateLimit,
  refundGenerationInfrastructureRateLimit: mocks.refundInfrastructureRateLimit,
  refundGenerationRateLimit: mocks.refundRateLimit,
}));
import { UpstreamProviderError } from "~/server/generate/errors";
import * as gateMock from "~/server/generate/complimentary-gate";
import { getGenerationProvider } from "~/server/generate/model-config";
import { POST } from "~/app/api/generate/stream/route";
import { emitLiveEvent } from "~/server/admin/live-events";

const estimateCostSummary = {
  kind: "estimate" as const,
  approximate: true,
  amountUsd: 0.01,
  display: "$0.0100 USD",
  pricingModel: "gpt-5.6-terra",
  usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
};

function request(
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return new Request("https://gitdiagram.com/api/generate/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ username: "openai", repo: "openai-node", ...body }),
  });
}

function mockEstimate(explanationInputTokens: number) {
  mocks.estimateCost.mockResolvedValue({
    costSummary: estimateCostSummary,
    estimatedInputTokens: explanationInputTokens,
    estimatedOutputTokens: 200,
    pricingModel: "gpt-5.6-terra",
    pricing: { inputPerMillionUsd: 1, outputPerMillionUsd: 1 },
    explanationInputTokens,
    graphStaticInputTokens: 100,
    graphRepairStaticInputTokens: 100,
  });
}

function readSseEvents(body: string): Array<Record<string, unknown>> {
  return body
    .split("\n\n")
    .filter((message) => message.startsWith("data: "))
    .map((message) => JSON.parse(message.slice(6)) as Record<string, unknown>);
}

describe("POST /api/generate/stream", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generateStructuredOutput.mockReset();
    mocks.getModel.mockReturnValue("gpt-5.6-terra");
    mocks.readComplimentaryMode.mockResolvedValue(true);
    mocks.shouldApplyComplimentaryGate.mockReturnValue(true);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getGithubData.mockResolvedValue({
      defaultBranch: "main",
      fileTree: "src/index.ts",
      pathTypes: new Map([["src/index.ts", "blob"]]),
      readme: "# OpenAI Node",
      isPrivate: false,
      stargazerCount: 10,
    });
    mocks.consumeInfrastructureRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
      consumed: true,
    });
    mocks.consumeRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
      consumed: true,
    });
    mocks.refundInfrastructureRateLimit.mockResolvedValue(undefined);
    mocks.refundRateLimit.mockResolvedValue(undefined);
    mocks.persistAudit.mockResolvedValue(undefined);
    mocks.clearFailureSummary.mockResolvedValue(undefined);
    mocks.saveDiagram.mockResolvedValue(true);
    mocks.finalizeQuota.mockResolvedValue(undefined);
    mocks.afterCallback = undefined;
    mocks.after.mockImplementation((callback: () => Promise<void>) => {
      mocks.afterCallback = callback;
    });
    mocks.buildStageTokenEstimate.mockImplementation(
      (
        estimate: {
          explanationInputTokens: number;
          graphStaticInputTokens: number;
          graphRepairStaticInputTokens: number;
        },
        stage: { stage: "explanation" } | { stage: "graph"; attempt: number },
      ) => {
        if (stage.stage === "explanation") {
          return estimate.explanationInputTokens + 6_000;
        }
        return stage.attempt === 1
          ? estimate.graphStaticInputTokens + 12_000
          : estimate.graphRepairStaticInputTokens + 20_000;
      },
    );
    mocks.registerActiveGeneration.mockResolvedValue(true);
    mocks.resolveRequestCredentials.mockImplementation(
      async (
        _request: Request,
        explicit: { apiKey?: string; githubPat?: string },
      ) => explicit,
    );
    mocks.unregisterActiveGeneration.mockResolvedValue(undefined);
    mocks.writePublicPreview.mockResolvedValue(true);
    mocks.cancellationCallback = undefined;
    mocks.startCancellationPolling.mockImplementation(
      ({ onCancelled }: { onCancelled: () => void }) => {
        mocks.cancellationCallback = onCancelled;
        return mocks.stopCancellationPolling;
      },
    );
  });

  it("throttles a complimentary caller before spending any upstream work", async () => {
    mockEstimate(1_000);
    mocks.consumeRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 900,
      consumed: true,
    });

    const response = await POST(request());
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("900");
    expect(body.error_code).toBe("RATE_LIMITED");
    expect(body.error).toContain("15 minutes");
    // Nothing downstream of the limiter may run: no GitHub fetch, no quota
    // reservation, no model call.
    expect(mocks.getGithubData).not.toHaveBeenCalled();
    expect(mocks.admitQuota).not.toHaveBeenCalled();
    expect(mocks.streamCompletion).not.toHaveBeenCalled();
  });

  it("refunds the rate-limit slot when the repository never resolved", async () => {
    mockEstimate(1_000);
    mocks.getGithubData.mockRejectedValue(new Error("Repository not found."));

    const response = await POST(
      request({}, { "x-forwarded-for": "203.0.113.7" }),
    );
    const body = await response.text();
    await mocks.afterCallback?.();

    expect(body).toContain("REPOSITORY_NOT_FOUND");
    expect(body).toContain("GitHub access");
    // Unverified, so the client must not report the repository's name.
    const terminal = readSseEvents(body).find(
      (event) => event.status === "error",
    );
    expect(terminal).toMatchObject({ used_own_key: false });
    expect(terminal).not.toHaveProperty("repository_visibility");
    // The caller reached a model call for nothing, so the slot goes back.
    expect(mocks.refundRateLimit).toHaveBeenCalledWith({
      clientIp: "203.0.113.7",
    });
    expect(mocks.streamCompletion).not.toHaveBeenCalled();
  });

  it("keeps the rate-limit slot once the repository was verified", async () => {
    mockEstimate(1_000);
    mocks.streamCompletion.mockRejectedValue(new Error("upstream exploded"));

    const response = await POST(
      request({}, { "x-forwarded-for": "203.0.113.7" }),
    );
    await response.text();
    await mocks.afterCallback?.();

    expect(mocks.refundRateLimit).not.toHaveBeenCalled();
  });

  it("names a repository on the live feed only once it is confirmed public", async () => {
    mockEstimate(1_000);
    const live = () =>
      vi
        .mocked(emitLiveEvent)
        .mock.calls.map(([event]) => [
          event.kind,
          event.repo,
          event.job?.state ?? null,
        ]);

    mocks.getGithubData.mockRejectedValueOnce(
      new Error("Repository not found."),
    );
    await (await POST(request())).text();
    await mocks.afterCallback?.();
    expect(live()).toEqual([["diagram.finished", "a repository", null]]);

    vi.mocked(emitLiveEvent).mockClear();
    mocks.streamCompletion.mockRejectedValue(new Error("upstream exploded"));
    await (await POST(request())).text();
    await mocks.afterCallback?.();
    expect(live()).toEqual([
      ["diagram.started", "openai/openai-node", "start"],
      ["diagram.finished", "openai/openai-node", "end"],
    ]);

    vi.mocked(emitLiveEvent).mockClear();
    mocks.resolveRequestCredentials.mockResolvedValue({ githubPat: "ghp_x" });
    await (await POST(request())).text();
    await mocks.afterCallback?.();
    expect(live()).toEqual([
      ["diagram.started", "a private repository", "start"],
      ["diagram.finished", "a private repository", "end"],
    ]);
  });

  it("ends the live job and closes the stream even when finalizing throws", async () => {
    mockEstimate(1_000);
    mocks.streamCompletion.mockRejectedValue(new Error("upstream exploded"));
    mocks.finalizeStream.mockRejectedValueOnce(new Error("storage exploded"));

    // The response ends (no hang until the platform timeout), and the end
    // goes out without waiting on the post-response work, which the
    // platform may cut.
    await (await POST(request())).text();

    expect(
      vi
        .mocked(emitLiveEvent)
        .mock.calls.map(([event]) => [event.kind, event.job?.state ?? null]),
    ).toEqual([
      ["diagram.started", "start"],
      ["diagram.finished", "end"],
    ]);
  });

  it("does not throttle a caller who brings their own API key", async () => {
    mockEstimate(1_000);
    mocks.resolveRequestCredentials.mockResolvedValue({ apiKey: "sk-user" });
    mocks.consumeRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 900,
    });

    const response = await POST(request());
    await response.text();

    expect(response.status).toBe(200);
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
  });

  it("rejects an oversized repository before reserving complimentary quota", async () => {
    mockEstimate(950_000);

    const response = await POST(request());
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("x-generation-session-id")).toBeTruthy();
    expect(body).toContain('"error_code":"TOKEN_LIMIT_EXCEEDED"');
    expect(mocks.admitQuota).not.toHaveBeenCalled();
    expect(mocks.streamCompletion).not.toHaveBeenCalled();
  });

  it("rejects a repository at exactly the hard token limit", async () => {
    mockEstimate(900_000);

    const response = await POST(request());
    const body = await response.text();

    expect(body).toContain('"error_code":"TOKEN_LIMIT_EXCEEDED"');
    expect(mocks.admitQuota).not.toHaveBeenCalled();
    expect(mocks.streamCompletion).not.toHaveBeenCalled();
  });

  it("allows a large repository on the server key when the daily gate is disabled", async () => {
    mockEstimate(150_000);
    mocks.readComplimentaryMode.mockResolvedValue(false);
    mocks.shouldApplyComplimentaryGate.mockReturnValue(false);
    mocks.admitQuota.mockResolvedValue({ admitted: false });
    mocks.streamCompletion.mockRejectedValue(new Error("Provider unavailable"));

    const response = await POST(request());
    const body = await response.text();

    expect(body).not.toContain('"error_code":"API_KEY_REQUIRED"');
    expect(body).not.toContain('"error_code":"DAILY_FREE_TOKEN_LIMIT_REACHED"');
    expect(body).toContain('"error_code":"STREAM_FAILED"');
    // Only counted, and it was refused here: neither stops the run.
    expect(mocks.admitQuota).toHaveBeenCalledWith(
      expect.objectContaining({ tokenLimit: Infinity }),
    );
    expect(mocks.streamCompletion).toHaveBeenCalledTimes(1);
    expect(mocks.finalizeQuota).not.toHaveBeenCalled();
    expect(mocks.estimateCost).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: undefined,
        includeGraphRepairInputTokens: true,
      }),
    );
  });

  it("uses same-origin stored credentials resolved at the request boundary", async () => {
    mockEstimate(950_000);
    mocks.resolveRequestCredentials.mockResolvedValueOnce({
      apiKey: "stored-openai-key",
      githubPat: "stored-github-pat",
    });
    const generationRequest = request();

    const response = await POST(generationRequest);
    await response.text();

    expect(mocks.resolveRequestCredentials).toHaveBeenCalledWith(
      generationRequest,
      { apiKey: undefined, githubPat: undefined },
    );
    expect(mocks.getGithubData).toHaveBeenCalledWith(
      "openai",
      "openai-node",
      "stored-github-pat",
      expect.any(AbortSignal),
      { keepFromArchive: readingWorth },
    );
    expect(mocks.estimateCost).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "stored-openai-key" }),
    );
  });

  it("commits only the in-flight stage bound before closing a failed stream", async () => {
    mockEstimate(100);
    mocks.admitQuota.mockResolvedValue({
      admitted: true,
      reservation: {
        reservationId: "reservation-1",
        quotaBucket: "daily",
        quotaDateUtc: "2026-07-13",
        quotaResetAt: "2026-07-14T00:00:00.000Z",
        reservedTokens: 10_000,
      },
    });
    mocks.streamCompletion.mockRejectedValue(new Error("Provider unavailable"));

    const response = await POST(request());
    const body = await response.text();

    expect(mocks.finalizeQuota).toHaveBeenCalledWith(
      expect.objectContaining({ committedTokens: 6_100 }),
    );
    expect(mocks.persistAudit).toHaveBeenCalledTimes(1);
    expect(mocks.persistAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        audit: expect.objectContaining({
          quotaStatus: "finalized",
          actualCommittedTokens: 6_100,
        }),
      }),
    );
    expect(body).toContain('"error_code":"STREAM_FAILED"');
    expect(body).toContain('"actualCommittedTokens":6100');
  });

  it("aborts shared generation work when distributed cancellation is observed", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const cancelToken = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    mocks.getGithubData.mockImplementation(
      (
        _username: string,
        _repo: string,
        _githubPat: string | undefined,
        signal: AbortSignal,
      ) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
          queueMicrotask(() => mocks.cancellationCallback?.());
        }),
    );

    const response = await POST(
      request({ session_id: sessionId, cancel_token: cancelToken }),
    );
    const body = await response.text();
    await mocks.afterCallback?.();

    expect(response.headers.get("x-generation-session-id")).toBe(sessionId);
    expect(mocks.registerActiveGeneration).toHaveBeenCalledWith(
      sessionId,
      cancelToken,
      expect.any(Function),
    );
    expect(mocks.startCancellationPolling).toHaveBeenCalledWith({
      sessionId,
      onCancelled: expect.any(Function),
    });
    expect(mocks.stopCancellationPolling).toHaveBeenCalledTimes(1);
    expect(mocks.unregisterActiveGeneration).toHaveBeenCalledWith(
      sessionId,
      cancelToken,
    );
    expect(mocks.streamCompletion).not.toHaveBeenCalled();
    expect(mocks.persistAudit).not.toHaveBeenCalled();
    expect(body).not.toContain('"status":"error"');
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"outcome":"cancelled"'),
    );
  });

  it("cancels immediately when the client aborted during request admission", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const cancelToken = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    const abortController = new AbortController();
    // The client disconnects while admission is still mid-Redis round trips,
    // so the request signal is already aborted before the route can attach
    // its abort listener (which would then never fire).
    mocks.resolveRequestCredentials.mockImplementation(
      async (
        _request: Request,
        explicit: { apiKey?: string; githubPat?: string },
      ) => {
        abortController.abort();
        return explicit;
      },
    );

    const response = await POST(
      new Request("https://gitdiagram.com/api/generate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "openai",
          repo: "openai-node",
          session_id: sessionId,
          cancel_token: cancelToken,
        }),
        signal: abortController.signal,
      }),
    );
    const body = await response.text();
    await mocks.afterCallback?.();

    expect(mocks.getGithubData).not.toHaveBeenCalled();
    expect(mocks.streamCompletion).not.toHaveBeenCalled();
    expect(body).not.toContain('"status":"error"');
    expect(mocks.unregisterActiveGeneration).toHaveBeenCalledWith(
      sessionId,
      cancelToken,
    );
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"outcome":"cancelled"'),
    );
  });

  it("commits the explanation-stage bound when cancelled mid-request", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const cancelToken = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    mockEstimate(100);
    mocks.admitQuota.mockResolvedValue({
      admitted: true,
      reservation: {
        reservationId: "reservation-1",
        quotaBucket: "daily",
        quotaDateUtc: "2026-07-13",
        quotaResetAt: "2026-07-14T00:00:00.000Z",
        reservedTokens: 30_000,
      },
    });
    mocks.streamCompletion.mockImplementation(
      ({ signal }: { signal: AbortSignal }) => ({
        stream: (async function* () {
          queueMicrotask(() => mocks.cancellationCallback?.());
          await new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          });
          yield "";
        })(),
        usagePromise: Promise.resolve(null),
      }),
    );

    const response = await POST(
      request({ session_id: sessionId, cancel_token: cancelToken }),
    );
    await response.text();

    expect(mocks.finalizeQuota).toHaveBeenCalledWith(
      expect.objectContaining({ committedTokens: 6_100 }),
    );
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"outcome":"cancelled"'),
    );
  });

  it.each([
    { measuredTokens: 100, committedTokens: 12_200 },
    { measuredTokens: 45_000, committedTokens: 45_000 },
  ])(
    "keeps measured usage of $measuredTokens when graph generation is cancelled",
    async ({ measuredTokens, committedTokens }) => {
      const sessionId = "550e8400-e29b-41d4-a716-446655440000";
      const cancelToken = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
      mockEstimate(100);
      mocks.admitQuota.mockResolvedValue({
        admitted: true,
        reservation: {
          reservationId: "reservation-1",
          quotaBucket: "daily",
          quotaDateUtc: "2026-07-13",
          quotaResetAt: "2026-07-14T00:00:00.000Z",
          reservedTokens: 30_000,
        },
      });
      const explanationUsage = {
        inputTokens: 80,
        outputTokens: measuredTokens - 80,
        totalTokens: measuredTokens,
      };
      mocks.streamCompletion.mockResolvedValue({
        stream: (async function* () {
          yield "<explanation>Measured explanation.</explanation>";
        })(),
        usagePromise: Promise.resolve(explanationUsage),
      });
      mocks.generateStructuredOutput.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
            queueMicrotask(() => mocks.cancellationCallback?.());
          }),
      );

      const response = await POST(
        request({ session_id: sessionId, cancel_token: cancelToken }),
      );
      await response.text();

      expect(mocks.finalizeQuota).toHaveBeenCalledWith(
        expect.objectContaining({ committedTokens }),
      );
      expect(console.info).toHaveBeenCalledWith(
        expect.stringContaining('"outcome":"cancelled"'),
      );
    },
  );

  it("fails closed when cancellation registration is unavailable", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const cancelToken = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    mocks.registerActiveGeneration.mockRejectedValueOnce(
      new Error("secret Upstash failure"),
    );

    const response = await POST(
      request({ session_id: sessionId, cancel_token: cancelToken }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error_code: "CANCELLATION_UNAVAILABLE",
    });
    expect(mocks.getGithubData).not.toHaveBeenCalled();
    expect(mocks.startCancellationPolling).not.toHaveBeenCalled();
  });

  it("sends a slim success audit without duplicating result bodies", async () => {
    mockEstimate(100);
    mocks.admitQuota.mockResolvedValue({
      admitted: true,
      reservation: {
        reservationId: "reservation-1",
        quotaBucket: "daily",
        quotaDateUtc: "2026-07-13",
        quotaResetAt: "2026-07-14T00:00:00.000Z",
        reservedTokens: 10_000,
      },
    });
    const usage = {
      inputTokens: 80,
      outputTokens: 20,
      totalTokens: 100,
      cachedInputTokens: 40,
      reasoningTokens: 10,
    };
    mocks.streamCompletion.mockResolvedValue({
      stream: (async function* () {
        yield "<explanation>Hello-world request flow.</explanation>";
      })(),
      usagePromise: Promise.resolve(usage),
    });
    const graph = {
      groups: [],
      nodes: [
        {
          id: "entrypoint",
          label: "Entry point",
          type: "TypeScript module",
          description: null,
          groupId: null,
          path: "src/index.ts",
          shape: "box",
        },
      ],
      edges: [],
    };
    mocks.generateStructuredOutput.mockResolvedValue({
      output: graph,
      rawText: JSON.stringify(graph),
      usage,
    });

    const response = await POST(request());
    const events = readSseEvents(await response.text());
    const terminal = events.find((event) => event.status === "complete");
    const terminalAudit = terminal?.latest_session_audit as
      Record<string, unknown> | undefined;

    expect(terminal).toMatchObject({
      status: "complete",
      explanation: "Hello-world request flow.",
      graph,
      used_own_key: false,
      repository_visibility: "public",
    });
    expect(terminal?.diagram).toEqual(expect.stringContaining("flowchart TD"));
    expect(terminal).not.toHaveProperty("graph_attempts");
    expect(terminalAudit).toMatchObject({
      status: "succeeded",
      quotaStatus: "finalized",
      actualCommittedTokens: 200,
      graph: null,
      graphAttempts: [],
      stageUsages: [],
      timeline: [],
    });
    expect(terminalAudit).not.toHaveProperty("explanation");
    expect(terminalAudit).not.toHaveProperty("compiledDiagram");
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"cached_input_tokens":80'),
    );
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"reasoning_tokens":20'),
    );
    expect(mocks.clearFailureSummary).not.toHaveBeenCalled();
    await mocks.afterCallback?.();
    expect(mocks.clearFailureSummary).toHaveBeenCalledWith({
      username: "openai",
      repo: "openai-node",
      githubPat: undefined,
      visibility: "public",
    });
    expect(mocks.writePublicPreview).toHaveBeenCalledWith({
      username: "openai",
      repo: "openai-node",
      diagram: expect.stringContaining("flowchart TD"),
      lastSuccessfulAt: expect.any(String),
    });
  });

  it("keeps the final cost labeled as an estimate when stage usage is missing", async () => {
    mockEstimate(100);
    mocks.admitQuota.mockResolvedValue({
      admitted: true,
      reservation: {
        reservationId: "reservation-1",
        quotaBucket: "daily",
        quotaDateUtc: "2026-07-13",
        quotaResetAt: "2026-07-14T00:00:00.000Z",
        reservedTokens: 20_000,
      },
    });
    mocks.streamCompletion.mockResolvedValue({
      stream: (async function* () {
        yield "<explanation>Usage-free explanation.</explanation>";
      })(),
      usagePromise: Promise.resolve(null),
    });
    const graph = {
      groups: [],
      nodes: [
        {
          id: "entrypoint",
          label: "Entry point",
          type: "TypeScript module",
          description: null,
          groupId: null,
          path: "src/index.ts",
          shape: "box",
        },
      ],
      edges: [],
    };
    mocks.generateStructuredOutput.mockResolvedValue({
      output: graph,
      rawText: JSON.stringify(graph),
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
    });

    const response = await POST(request());
    const terminal = readSseEvents(await response.text()).find(
      (event) => event.status === "complete",
    );

    expect(terminal?.cost_summary).toMatchObject({
      kind: "estimate",
      approximate: true,
      note: expect.stringContaining("remains an estimate"),
    });
  });

  it("streams complete output beyond estimates and accounts for all measured tokens", async () => {
    mockEstimate(100);
    mocks.admitQuota.mockResolvedValue({
      admitted: true,
      reservation: {
        reservationId: "reservation-1",
        quotaBucket: "daily",
        quotaDateUtc: "2026-07-13",
        quotaResetAt: "2026-07-14T00:00:00.000Z",
        reservedTokens: 10_000,
      },
    });
    const usage = {
      inputTokens: 80,
      outputTokens: 12_000,
      totalTokens: 12_080,
    };
    const sourceChunks = [
      "<explanation>",
      "Hello",
      " ",
      "streaming",
      " world.",
      "</explanation>",
    ];
    mocks.streamCompletion.mockResolvedValue({
      stream: (async function* () {
        yield* sourceChunks;
      })(),
      usagePromise: Promise.resolve(usage),
    });
    const graph = {
      groups: [],
      nodes: [
        {
          id: "entrypoint",
          label: "Entry point",
          type: "TypeScript module",
          description: null,
          groupId: null,
          path: "src/index.ts",
          shape: "box",
        },
      ],
      edges: [],
    };
    mocks.generateStructuredOutput.mockResolvedValue({
      output: graph,
      rawText: JSON.stringify(graph),
      usage,
    });

    const response = await POST(request());
    const events = readSseEvents(await response.text());
    const explanationChunks = events
      .filter((event) => event.status === "explanation_chunk")
      .map((event) => event.chunk as string);

    expect(mocks.streamCompletion.mock.calls[0]?.[0]).not.toHaveProperty(
      "maxOutputTokens",
    );
    expect(
      mocks.generateStructuredOutput.mock.calls[0]?.[0],
    ).not.toHaveProperty("maxOutputTokens");
    expect(mocks.finalizeQuota).toHaveBeenCalledWith(
      expect.objectContaining({ committedTokens: 24_160 }),
    );
    expect(explanationChunks.join("")).toBe(sourceChunks.join(""));
    expect(explanationChunks.length).toBeLessThan(sourceChunks.length);
    expect(events.at(-1)).toMatchObject({
      status: "complete",
      explanation: "Hello streaming world.",
    });
  });

  it("logs sanitized validation categories for successful retry sessions", async () => {
    mockEstimate(100);
    mocks.admitQuota.mockResolvedValue({
      admitted: true,
      reservation: {
        reservationId: "reservation-1",
        quotaBucket: "daily",
        quotaDateUtc: "2026-07-13",
        quotaResetAt: "2026-07-14T00:00:00.000Z",
        reservedTokens: 50_000,
      },
    });
    const usage = { inputTokens: 80, outputTokens: 20, totalTokens: 100 };
    mocks.streamCompletion.mockResolvedValue({
      stream: (async function* () {
        yield "<explanation>Retry diagnostics.</explanation>";
      })(),
      usagePromise: Promise.resolve(usage),
    });
    const invalidGraph = {
      groups: [],
      nodes: [
        {
          id: "entrypoint",
          label: "Entry point",
          type: "TypeScript module",
          description: null,
          groupId: null,
          path: "src/private-name.ts",
          shape: "box",
        },
      ],
      edges: [],
    };
    const validGraph = {
      ...invalidGraph,
      nodes: [{ ...invalidGraph.nodes[0], path: "src/index.ts" }],
    };
    mocks.generateStructuredOutput
      .mockResolvedValueOnce({
        output: invalidGraph,
        rawText: JSON.stringify(invalidGraph),
        usage,
      })
      .mockResolvedValueOnce({
        output: validGraph,
        rawText: JSON.stringify(validGraph),
        usage,
      });

    const response = await POST(request());
    await response.text();
    const finishLog = vi
      .mocked(console.info)
      .mock.calls.map(([value]) => String(value))
      .find((value) => value.includes('"event":"generate.stream.finished"'));
    const finishEvent = JSON.parse(finishLog ?? "{}") as Record<
      string,
      unknown
    >;

    expect(finishEvent.graph_validation_categories).toEqual({
      missing_repository_path: 1,
    });
    expect(finishLog).not.toContain("private-name");
  });
  it.each([false, true])(
    "generates architecture in one Luna request, dropping an arrow to nowhere (%s)",
    async (stray) => {
      mocks.getModel.mockReturnValue("gpt-5.6-luna");
      mocks.readComplimentaryMode.mockResolvedValue(false);
      mocks.shouldApplyComplimentaryGate.mockReturnValue(false);
      const paths = Array.from(
        { length: 12 },
        (_, i) => `src/component${i}.ts`,
      );
      mocks.getGithubData.mockResolvedValue({
        defaultBranch: "main",
        fileTree: paths.join("\n"),
        pathTypes: new Map(paths.map((path) => [path, "blob"])),
        readme: "Application",
        isPrivate: false,
        stargazerCount: 0,
      });
      mockEstimate(1000);
      const usage = {
        inputTokens: 1000,
        outputTokens: 1000,
        totalTokens: 2000,
        serviceTier: "priority",
      };
      const explanation = 'A sourced application brief with "quoted" paths.';
      const output = JSON.stringify({
        explanation,
        groups: [{ name: "", nodes: ["1 | Entry"] }],
        edges: stray ? ["x9 > 1 calls"] : [],
      });
      mocks.streamCompletion.mockResolvedValue({
        stream: (async function* () {
          for (let i = 0; i < output.length; i += 17)
            yield output.slice(i, i + 17);
        })(),
        usagePromise: Promise.resolve(usage),
      });
      const response = await POST(request());
      const events = readSseEvents(await response.text());
      const terminal = events.find((event) => event.status === "complete");
      expect(
        events
          .filter((e) => e.status === "explanation_chunk")
          .map((e) => e.chunk)
          .join(""),
      ).toBe(explanation);
      expect(mocks.streamCompletion).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gpt-5.6-luna",
          userPrompt: expect.stringContaining("<map>"),
        }),
      );
      expect(mocks.generateStructuredOutput).not.toHaveBeenCalled();
      expect(terminal).toMatchObject({
        cost_summary: {
          kind: "actual",
          amountUsd: 0.0028,
          pricingModel: "gpt-5.6-luna",
        },
        latest_session_audit: {
          model: "gpt-5.6-luna",
          analysisModel: "gpt-5.6-luna",
        },
      });
    },
  );
  describe("when OpenAI refuses GitDiagram's own key", () => {
    const outOfCredit = new UpstreamProviderError(
      "429 You exceeded your current quota, please check your plan and billing details.",
      { cause: { code: "insufficient_quota" } },
    );
    const rateLimited = new UpstreamProviderError(
      "429 Rate limit reached for gpt-6-luna",
      { cause: { code: "rate_limit_exceeded" } },
    );

    it.each([
      ["out of credit", outOfCredit, "aws-key", {}, true],
      ["switched off", outOfCredit, "aws-key", {}, false, "false"],
      ["rate limited", rateLimited, "aws-key", {}, false],
      ["no backup key", outOfCredit, "", {}, false],
      ["a visitor's key", outOfCredit, "aws-key", { apiKey: "sk-own" }, false],
    ])(
      "%s",
      async (_name, error, backupKey, credentials, moves, enabled = "true") => {
        vi.stubEnv("BEDROCK_API_KEY", backupKey);
        vi.stubEnv("BEDROCK_BACKUP_ENABLED", enabled);
        const warning = vi
          .spyOn(console, "warn")
          .mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
          const qwen = "qwen.qwen3-coder-480b-a35b-instruct";
          mocks.getModel.mockImplementation((provider?: string) =>
            provider === "bedrock" ? qwen : "gpt-6-luna",
          );
          mocks.readComplimentaryMode.mockResolvedValue(false);
          mocks.shouldApplyComplimentaryGate.mockReturnValue(false);
          mocks.resolveRequestCredentials.mockReturnValue(credentials);
          mockEstimate(1000);
          mocks.streamCompletion
            .mockReset()
            .mockImplementation(async ({ provider }: { provider: string }) => {
              if (provider === "openai") throw error;
              return {
                stream: (async function* () {
                  yield JSON.stringify({
                    explanation: "Backup result",
                    groups: [{ name: "", nodes: ["1 | Entry"] }],
                    edges: [],
                  });
                })(),
                usagePromise: Promise.resolve({
                  inputTokens: 1000,
                  outputTokens: 1000,
                  totalTokens: 2000,
                }),
              };
            });
          const events = readSseEvents(await (await POST(request())).text());
          expect(
            mocks.streamCompletion.mock.calls.map(([call]) => call.provider),
          ).toEqual(moves ? ["openai", "bedrock"] : ["openai"]);
          if (!moves) {
            expect(events.at(-1)?.status).toBe("error");
            return;
          }
          expect(events.at(-1)).toMatchObject({
            status: "complete",
            explanation: "Backup result",
            latest_session_audit: { provider: "bedrock", model: qwen },
          });
          expect(warning).toHaveBeenCalledWith(
            expect.stringMatching(
              /generate\.stream\.fallback.*"to":"bedrock","reason":"out_of_credit"/,
            ),
          );
        } finally {
          vi.restoreAllMocks();
          vi.unstubAllEnvs();
        }
      },
    );
  });

  it.each([
    "healthy",
    "still streaming",
    "504",
    "partial",
    "slow",
    "invalid",
    "both fail",
  ])(
    "keeps Ember primary and falls back to Luna once per diagram (%s)",
    async (scenario) => {
      vi.useFakeTimers();
      const warning = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      try {
        vi.mocked(getGenerationProvider).mockReturnValueOnce("meta");
        mocks.getModel.mockReturnValue("muse-ember-1.1");
        mocks.readComplimentaryMode.mockResolvedValue(false);
        mocks.shouldApplyComplimentaryGate.mockReturnValue(false);
        mockEstimate(1000);
        const output = (explanation: string) =>
          JSON.stringify({
            explanation,
            groups: [{ name: "", nodes: ["1 | Entry"] }],
            edges: [],
          });
        mocks.generateStructuredOutput.mockRejectedValue(new Error("504"));
        mocks.streamCompletion
          .mockReset()
          .mockImplementation(
            async ({
              provider,
              signal,
            }: {
              provider: string;
              signal: AbortSignal;
            }) => {
              if (
                scenario === "both fail" ||
                (scenario === "504" && provider === "meta")
              )
                throw new Error("504 gateway timeout");
              return {
                stream: (async function* () {
                  if (provider === "openai") {
                    yield output("Luna result");
                    return;
                  }
                  if (scenario === "still streaming") {
                    const result = output("Ember result");
                    const graph = result.indexOf('"groups"');
                    yield result.slice(0, graph);
                    await new Promise((resolve) => setTimeout(resolve, 20_000));
                    signal.throwIfAborted();
                    yield result.slice(graph, graph + 12);
                    await new Promise((resolve) => setTimeout(resolve, 9_000));
                    signal.throwIfAborted();
                    yield result.slice(graph + 12);
                    return;
                  }
                  if (scenario === "partial" || scenario === "slow") {
                    yield '{"explanation":"Abandoned';
                    if (scenario === "slow")
                      await new Promise((_, reject) =>
                        signal.addEventListener(
                          "abort",
                          () => reject(signal.reason),
                          { once: true },
                        ),
                      );
                    throw new Error("disconnected");
                  }
                  yield scenario === "invalid" ? "{}" : output("Ember result");
                })(),
                usagePromise: Promise.resolve({
                  inputTokens: 1000,
                  outputTokens: 1000,
                  totalTokens: 2000,
                  serviceTier: "default",
                }),
              };
            },
          );
        const body = (await POST(request())).text();
        await vi.advanceTimersByTimeAsync(18_001);
        if (scenario === "slow" || scenario === "still streaming")
          expect(mocks.streamCompletion).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(12_000);
        const events = readSseEvents(await body);
        const fallback =
          scenario !== "healthy" && scenario !== "still streaming";
        expect(mocks.getGithubData).toHaveBeenCalledTimes(1);
        expect(mocks.streamCompletion).toHaveBeenCalledTimes(fallback ? 2 : 1);
        expect(mocks.streamCompletion.mock.calls[0]?.[0]).toMatchObject({
          provider: "meta",
          model: "muse-ember-1.1",
        });
        if (fallback) {
          expect(mocks.streamCompletion.mock.calls[1]?.[0]).toMatchObject({
            provider: "openai",
            model: "gpt-6-luna",
          });
          expect(events).toContainEqual(
            expect.objectContaining({
              status: "explanation",
              explanation: "",
              message: expect.stringContaining("Luna"),
            }),
          );
        }
        if (scenario === "both fail") {
          expect(events.at(-1)?.status).toBe("error");
          return;
        }
        expect(events.at(-1)).toMatchObject({
          status: "complete",
          explanation: fallback ? "Luna result" : "Ember result",
          latest_session_audit: {
            provider: fallback ? "openai" : "meta",
            model: fallback ? "gpt-6-luna" : "muse-ember-1.1",
            analysisModel: fallback ? "gpt-6-luna" : "muse-ember-1.1",
          },
        });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        warning.mockRestore();
        vi.useRealTimers();
      }
    },
  );
  describe("with Sarvam first", () => {
    const SECRET = "SecretPrivateThing";
    const answer = (
      explanation: string,
      nodes = 1,
      edges: Array<[string, string]> = [],
    ) =>
      JSON.stringify({
        explanation,
        groups: [
          {
            name: "",
            nodes: Array.from({ length: nodes }, (_, i) => `x${i} | ${SECRET}`),
          },
        ],
        edges: edges.map(([from, to]) => `${from} > ${to} calls`),
      });
    const refused = (status: number) =>
      new UpstreamProviderError(`${status} ${SECRET}`, { cause: { status } });

    async function draw(options: {
      sarvam: string | Error;
      luna?: Error;
      freeOnly?: boolean;
      freeFirst?: boolean;
      quotaLeft?: boolean | Error;
    }) {
      mocks.mayUseFreeTokensFirst.mockReturnValue(options.freeFirst ?? false);
      vi.mocked(getGenerationProvider).mockReturnValueOnce("sarvam");
      mocks.getModel.mockImplementation((provider?: string) =>
        provider === "openai" ? "gpt-6-luna" : "deepseekv4.1-flash-1214",
      );
      mocks.readComplimentaryMode.mockResolvedValue(options.freeOnly ?? false);
      mocks.shouldApplyComplimentaryGate.mockImplementation(
        (gate: { enabled: boolean; provider: string; apiKey?: string }) =>
          gate.enabled && gate.provider === "openai" && !gate.apiKey,
      );
      mockEstimate(1000);
      mocks.admitQuota.mockImplementation(async () => {
        if (options.quotaLeft instanceof Error) throw options.quotaLeft;
        return options.quotaLeft
          ? {
              admitted: true,
              reservation: {
                quotaDateUtc: "2026-12-24",
                quotaBucket: "luna",
                reservedTokens: 30_000,
                quotaResetAt: "2026-12-25T00:00:00Z",
              },
            }
          : {
              admitted: false,
              message: "Daily limit reached.",
              quotaResetAt: "2026-12-25T00:00:00Z",
            };
      });
      mocks.streamCompletion
        .mockReset()
        .mockImplementation(async ({ provider }: { provider: string }) => {
          const luna = provider === "openai";
          if (!luna && options.sarvam instanceof Error) throw options.sarvam;
          if (luna && options.luna) throw options.luna;
          return {
            stream: (async function* () {
              yield luna ? answer("Luna result") : (options.sarvam as string);
            })(),
            usagePromise: Promise.resolve({
              inputTokens: luna ? 1000 : 700,
              outputTokens: luna ? 1000 : 70,
              totalTokens: luna ? 2000 : 770,
            }),
          };
        });
      const warning = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const events = readSseEvents(await (await POST(request())).text());
      const logs = [warning, vi.mocked(console.info), vi.mocked(console.error)]
        .flatMap((log) => log.mock.calls.map(([line]) => String(line)))
        .join("\n");
      warning.mockRestore();
      expect(logs).not.toContain(SECRET);
      const finished = JSON.parse(
        logs.split("\n").find((l) => l.includes("generate.stream.finished"))!,
      ) as Record<string, unknown>;
      const asked = mocks.streamCompletion.mock.calls.map(
        ([call]) => (call as { provider: string }).provider,
      );
      return { events, last: events.at(-1), finished, asked };
    }

    it("neither blocks nor counts its diagrams in free-only mode", async () => {
      const { last, finished, asked } = await draw({
        sarvam: answer("Sarvam result"),
        freeOnly: true,
        quotaLeft: false,
      });
      expect(asked).toEqual(["sarvam"]);
      expect(last).toMatchObject({
        status: "complete",
        explanation: "Sarvam result",
        cost_summary: {
          kind: "actual",
          pricingModel: "deepseekv4.1-flash-1214",
        },
      });
      expect(mocks.admitQuota).not.toHaveBeenCalled();
      expect(mocks.finalizeQuota).not.toHaveBeenCalled();
      expect(finished).toMatchObject({
        provider: "sarvam",
        fallback_reason: null,
        quota_committed_tokens: null,
      });
    });

    it.each([
      ["out of credit", refused(402), "out_of_credit", 402],
      ["rate limited", refused(429), "rate_limited", 429],
      ["not JSON", `{"explanation":"${SECRET}`, "invalid_answer", null],
      ["no arrows", answer("x", 34), "unusable_graph", null],
      ["wrong arrows", answer("x", 3, [["x0", "x9"]]), "unusable_graph", null],
    ])(
      "draws with Luna once, and says so (%s)",
      async (_name, sarvam, reason, status) => {
        const { events, last, finished, asked } = await draw({ sarvam });
        expect(asked).toEqual(["sarvam", "openai"]);
        expect(mocks.generateStructuredOutput).not.toHaveBeenCalled();
        expect(events).toContainEqual(
          expect.objectContaining({
            explanation: "",
            notice: expect.stringContaining("GPT-6 Luna"),
          }),
        );
        expect(last).toMatchObject({
          status: "complete",
          explanation: "Luna result",
        });
        expect(finished).toMatchObject({
          provider: "openai",
          fallback_from: "sarvam",
          fallback_reason: reason,
          fallback_status: status,
          free_tokens_first: null,
        });
        // Paid from OpenAI's credit when need be, but still counted.
        expect(mocks.admitQuota).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ tokenLimit: Infinity }),
        );
      },
    );

    it("counts only Luna's tokens when it takes over in free-only mode", async () => {
      const { last, finished, asked } = await draw({
        sarvam: answer("x", 34),
        freeOnly: true,
        quotaLeft: true,
      });
      expect(asked).toEqual(["sarvam", "openai"]);
      expect(last?.status).toBe("complete");
      expect(mocks.admitQuota).toHaveBeenCalledTimes(1);
      expect(mocks.finalizeQuota).toHaveBeenCalledWith(
        expect.objectContaining({ committedTokens: 2000 }),
      );
      // The cost and the log still hold both.
      expect(finished.total_tokens).toBe(2770);
      expect(last?.cost_summary).toMatchObject({
        pricingModel: "deepseekv4.1-flash-1214 + gpt-6-luna",
      });
    });

    it("gives a public diagram to Luna while the free tokens last", async () => {
      const { events, last, finished, asked } = await draw({
        sarvam: answer("Sarvam result"),
        freeFirst: true,
        quotaLeft: true,
      });
      expect(asked).toEqual(["openai"]);
      expect(last).toMatchObject({
        status: "complete",
        explanation: "Luna result",
        latest_session_audit: { model: "gpt-6-luna" },
      });
      expect(events.some((event) => event.notice)).toBe(false);
      // One request's worth, below the day's limit, then what it really used.
      expect(mocks.admitQuota).toHaveBeenCalledExactlyOnceWith({
        model: "gpt-6-luna",
        requestedTokens: 7_000,
        tokenLimit: 9_500_000,
      });
      expect(mocks.finalizeQuota).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ committedTokens: 2000 }),
      );
      expect(finished).toMatchObject({
        provider: "openai",
        free_tokens_first: "used",
        fallback_reason: null,
        quota_committed_tokens: 2000,
      });
    });

    it.each([
      ["used up", false, "used_up"],
      ["unreachable", new Error("Upstash request timed out."), "unreachable"],
    ])(
      "goes quietly to Sarvam when the free tokens are %s",
      async (_name, quotaLeft, state) => {
        const { events, last, finished, asked } = await draw({
          sarvam: answer("Sarvam result"),
          freeFirst: true,
          quotaLeft,
        });
        expect(asked).toEqual(["sarvam"]);
        expect(last?.status).toBe("complete");
        expect(events.some((event) => event.notice)).toBe(false);
        expect(mocks.finalizeQuota).not.toHaveBeenCalled();
        expect(finished).toMatchObject({
          provider: "sarvam",
          free_tokens_first: state,
          fallback_from: null,
          fallback_reason: null,
        });
      },
    );

    it.each([
      // Refused, so nothing was used.
      ["refused", refused(429), 0],
      // Broke off: held at one request's estimate, as OpenAI does not say.
      ["broken off", new UpstreamProviderError("terminated"), 7_000],
    ])(
      "draws on Sarvam once when Luna is %s, and still counts Luna",
      async (_name, luna, committedTokens) => {
        const { events, last, finished, asked } = await draw({
          sarvam: answer("Sarvam result"),
          luna,
          freeFirst: true,
          quotaLeft: true,
        });
        expect(asked).toEqual(["openai", "sarvam"]);
        expect(last?.explanation).toBe("Sarvam result");
        expect(events).toContainEqual(
          expect.objectContaining({
            notice: expect.stringContaining("DeepSeek V4.1 Flash"),
          }),
        );
        expect(mocks.finalizeQuota).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ committedTokens }),
        );
        expect(finished).toMatchObject({
          provider: "sarvam",
          free_tokens_first: "used",
          fallback_from: "openai",
          quota_committed_tokens: committedTokens,
        });
      },
    );

    it("asks nobody a third time when both fail", async () => {
      const { last, asked } = await draw({
        sarvam: new UpstreamProviderError("503 overloaded"),
        luna: new UpstreamProviderError("503 overloaded"),
        freeFirst: true,
        quotaLeft: true,
      });
      expect(asked).toEqual(["openai", "sarvam"]);
      expect(last?.status).toBe("error");
      expect(mocks.admitQuota).toHaveBeenCalledTimes(1);
    });

    it("stops with the daily message when the free tokens are gone too", async () => {
      const { events, last, asked } = await draw({
        sarvam: refused(402),
        freeOnly: true,
        quotaLeft: false,
      });
      expect(asked).toEqual(["sarvam"]);
      expect(last).toMatchObject({
        status: "error",
        error: "Daily limit reached.",
        error_code: "DAILY_FREE_TOKEN_LIMIT_REACHED",
        quota_reset_at: "2026-12-25T00:00:00Z",
      });
      expect(events.some((event) => event.notice)).toBe(false);
      expect(mocks.finalizeQuota).not.toHaveBeenCalled();
    });
  });

  it("recovers a slow Luna stream once, resets partial text, and accounts for cancelled usage", async () => {
    vi.useFakeTimers();
    try {
      mocks.getModel.mockReturnValue("gpt-5.6-luna");
      mockEstimate(1000);
      mocks.admitQuota.mockResolvedValue({
        admitted: true,
        reservation: {
          quotaDateUtc: "2026-09-18",
          quotaBucket: "anonymous",
          reservedTokens: 30_000,
          quotaResetAt: "2026-09-19T00:00:00Z",
        },
      });
      const usage = {
        inputTokens: 1000,
        outputTokens: 1000,
        totalTokens: 2000,
        serviceTier: "priority",
      };
      const output = JSON.stringify({
        explanation: "Fresh overview",
        groups: [{ name: "", nodes: ["1 | Entry"] }],
        edges: [],
      });
      let firstSignal: AbortSignal | undefined;
      mocks.streamCompletion.mockReset();
      mocks.streamCompletion
        .mockImplementationOnce(async ({ signal }: { signal: AbortSignal }) => {
          firstSignal = signal;
          return {
            stream: (async function* () {
              yield '{"explanation":"Abandoned';
              await new Promise((_, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason), {
                  once: true,
                });
              });
            })(),
            usagePromise: Promise.resolve(null),
          };
        })
        .mockResolvedValueOnce({
          stream: (async function* () {
            yield output;
          })(),
          usagePromise: Promise.resolve(usage),
        });
      const response = await POST(request());
      const body = response.text();
      await vi.advanceTimersByTimeAsync(18_001);
      const events = readSseEvents(await body);
      expect(firstSignal?.aborted).toBe(true);
      expect(mocks.streamCompletion).toHaveBeenCalledTimes(2);
      expect(mocks.streamCompletion.mock.calls[1]?.[0]).toMatchObject({
        model: "gpt-5.6-luna",
        reasoningEffort: "medium",
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          status: "explanation",
          explanation: "",
          message: "Retrying a slow model request...",
        }),
      );
      expect(events.find((event) => event.status === "complete")).toMatchObject(
        {
          explanation: "Fresh overview",
          cost_summary: {
            kind: "estimate",
            approximate: true,
            usage: {
              inputTokens: 2000,
              outputTokens: 9000,
              totalTokens: 11_000,
            },
          },
        },
      );
      expect(mocks.finalizeQuota).toHaveBeenCalledWith(
        expect.objectContaining({ committedTokens: 11_000 }),
      );
      expect(mocks.generateStructuredOutput).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the day's free tokens, counted by the real quota scripts", () => {
  const LIMIT = 9_500_000;
  // 1,000 tokens in and the 8,000 assumed out: what a run asks to hold.
  const REQUEST = 9_000;
  const LUNA_USES = 2_000;
  const NOW = Date.parse("2026-12-24T12:00:00Z");
  const day = (date: string) =>
    `quota:v2:${date}:openai-complimentary-small-models`;
  const TODAY = day("2026-12-24");
  const TOMORROW = day("2026-12-25");

  /** What the store holds, run by the state worker's own script handlers. */
  let hashes: Map<string, Map<string, string>>;
  let leases: Map<string, Map<string, number>>;
  /** Every trip to the store about the quota, in order. */
  let trips: Array<"early read" | "hold" | "settle">;
  /** Answers the early read instead of the store. */
  let answerEarlyRead: (() => Promise<Response>) | null;
  let whileGithubIsRead: () => void;
  let isPrivate: boolean;

  function call(name: string, ...args: (string | number)[]): unknown {
    const [key, ...rest] = args.map(String) as [string, ...string[]];
    const hash = hashes.get(key) ?? new Map<string, string>();
    const lease = leases.get(key) ?? new Map<string, number>();
    const expired = () =>
      [...lease].filter(([, at]) => at <= Number(rest[1])).map(([id]) => id);
    switch (name) {
      case "HGET":
        return hash.get(rest[0]!) ?? null;
      case "HEXISTS":
        return hash.has(rest[0]!) ? 1 : 0;
      case "HSET":
        for (let i = 0; i < rest.length; i += 2)
          hash.set(rest[i]!, rest[i + 1]!);
        hashes.set(key, hash);
        return 1;
      case "HDEL":
        return rest.filter((field) => hash.delete(field)).length;
      case "ZADD":
        leases.set(key, lease.set(rest[1]!, Number(rest[0])));
        return 1;
      case "ZREM":
        return lease.delete(rest[0]!) ? 1 : 0;
      case "ZRANGEBYSCORE":
        return expired();
      case "ZREMRANGEBYSCORE":
        return expired().filter((id) => lease.delete(id)).length;
      case "EXPIRE":
        return 1;
    }
    throw new Error(`Unexpected ${name}`);
  }

  const settled = (key = TODAY) =>
    Number(hashes.get(key)?.get("used_tokens") ?? 0);
  const held = (key = TODAY) =>
    Number(hashes.get(key)?.get("reserved_tokens") ?? 0);
  const settle = (tokens: number, key = TODAY) =>
    call("HSET", key, "used_tokens", tokens);

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    for (const level of ["info", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => undefined);
    for (const [name, value] of Object.entries({
      ALLOW_LIVE_STORAGE_IN_TESTS: "1",
      UPSTASH_REDIS_REST_URL: "https://state.test",
      UPSTASH_REDIS_REST_TOKEN: "test",
      OPENAI_API_KEY: "test",
      SARVAM_API_KEY: "test",
      AI_PROVIDER: "",
      OPENAI_COMPLIMENTARY_GATE_ENABLED: "",
      OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS: "",
      OPENAI_COMPLIMENTARY_MODEL_FAMILY: "",
    }))
      vi.stubEnv(name, value);
    hashes = new Map();
    leases = new Map();
    trips = [];
    answerEarlyRead = null;
    whileGithubIsRead = () => undefined;
    isPrivate = false;

    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      if (!String(url).startsWith("https://state.test"))
        return new Response(null, { status: 404 });
      const body = JSON.parse(init.body) as unknown[];
      const pipeline = url.endsWith("/pipeline");
      if (body[0] === "HGET") {
        trips.push("early read");
        if (answerEarlyRead) return answerEarlyRead();
        return Response.json({
          result: call("HGET", ...(body.slice(1) as string[])),
        });
      }
      trips.push(pipeline ? "hold" : "settle");
      const commands = (pipeline ? body : [body]) as string[][];
      const replies = commands.map(([, script, count, ...rest]) => {
        const values = rest.map(String);
        const keys = values.slice(0, Number(count));
        const args = values.slice(Number(count));
        return { result: evaluate(call, script!, keys, args) };
      });
      return Response.json(pipeline ? replies : replies[0]);
    });

    const gate = await vi.importActual<typeof ComplimentaryGate>(
      "~/server/generate/complimentary-gate",
    );
    const models = await vi.importActual<typeof ModelConfig>(
      "~/server/generate/model-config",
    );
    mocks.admitQuota.mockImplementation(gate.admitComplimentaryQuota);
    mocks.finalizeQuota.mockImplementation(gate.finalizeComplimentaryQuota);
    mocks.readSettledFreeTokens.mockImplementation(gate.readSettledFreeTokens);
    mocks.mayUseFreeTokensFirst.mockImplementation(
      gate.mayUseFreeTokensFirst as () => boolean,
    );
    mocks.shouldApplyComplimentaryGate.mockImplementation(
      gate.shouldApplyComplimentaryGate,
    );
    mocks.buildStageTokenEstimate.mockImplementation(
      gate.buildComplimentaryStageTokenEstimate,
    );
    vi.mocked(gateMock.buildComplimentaryAdmissionTokens).mockImplementation(
      gate.buildComplimentaryAdmissionTokens,
    );
    vi.mocked(gateMock.getFreeFirstLimitTokens).mockImplementation(
      gate.getFreeFirstLimitTokens,
    );
    mocks.readComplimentaryMode.mockResolvedValue(false);
    mocks.getModel.mockImplementation(models.getModel);
    vi.mocked(getGenerationProvider).mockImplementation(
      models.getGenerationProvider,
    );

    mockEstimate(1_000);
    mocks.getGithubData.mockImplementation(async () => {
      // Longer than the store takes to answer here.
      await new Promise((resolve) => setTimeout(resolve, 20));
      whileGithubIsRead();
      return {
        defaultBranch: "main",
        fileTree: "src/index.ts",
        pathTypes: new Map([["src/index.ts", "blob"]]),
        readme: "# OpenAI Node",
        isPrivate,
        stargazerCount: 10,
      };
    });
    const allowed = { allowed: true, retryAfterSeconds: 0, consumed: true };
    mocks.consumeInfrastructureRateLimit.mockResolvedValue(allowed);
    mocks.consumeRateLimit.mockResolvedValue(allowed);
    mocks.resolveRequestCredentials.mockImplementation(
      async (_request: Request, explicit: object) => explicit,
    );
    mocks.startCancellationPolling.mockReturnValue(
      mocks.stopCancellationPolling,
    );
    mocks.persistAudit.mockResolvedValue(undefined);
    mocks.clearFailureSummary.mockResolvedValue(undefined);
    mocks.saveDiagram.mockResolvedValue(true);
    mocks.writePublicPreview.mockResolvedValue(true);
    mocks.streamCompletion.mockReset().mockImplementation(async () => ({
      stream: (async function* () {
        yield JSON.stringify({
          explanation: "Overview",
          groups: [{ name: "", nodes: ["1 | Entry"] }],
          edges: [],
        });
      })(),
      usagePromise: Promise.resolve({
        inputTokens: 1_500,
        outputTokens: 500,
        totalTokens: LUNA_USES,
      }),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function draw() {
    const events = readSseEvents(await (await POST(request())).text());
    return events.at(-1);
  }
  const finished = () =>
    vi
      .mocked(console.info)
      .mock.calls.map(([line]) => JSON.parse(String(line)))
      .filter(({ event }) => event === "generate.stream.finished") as Array<
      Record<string, unknown>
    >;
  const asked = () =>
    mocks.streamCompletion.mock.calls.map(
      ([params]) => (params as { provider: string }).provider,
    );

  it("holds and settles a run below the limit as before", async () => {
    settle(LIMIT - REQUEST);

    expect(await draw()).toMatchObject({ status: "complete" });
    expect(asked()).toEqual(["openai"]);
    expect(trips).toEqual(["early read", "hold", "settle"]);
    expect([settled(), held()]).toEqual([LIMIT - REQUEST + LUNA_USES, 0]);
    expect(finished()).toMatchObject([
      { free_tokens_first: "used", free_tokens_hold_skipped: false },
    ]);
  });

  it("asks for no hold once this run cannot fit, and counts nothing", async () => {
    settle(LIMIT - REQUEST + 1);

    expect(await draw()).toMatchObject({ status: "complete" });
    expect(asked()).toEqual(["sarvam"]);
    expect(trips).toEqual(["early read"]);
    expect([settled(), held()]).toEqual([LIMIT - REQUEST + 1, 0]);
    expect(finished()).toMatchObject([
      { free_tokens_first: "used_up", free_tokens_hold_skipped: true },
    ]);
  });

  it("leaves it to the hold when only held tokens fill the day", async () => {
    settle(1_000);
    call("HSET", TODAY, "reserved_tokens", LIMIT);

    await draw();
    expect(asked()).toEqual(["sarvam"]);
    expect(trips).toEqual(["early read", "hold"]);
    expect([settled(), held()]).toEqual([1_000, LIMIT]);
    expect(finished()).toMatchObject([
      { free_tokens_first: "used_up", free_tokens_hold_skipped: false },
    ]);
  });

  it("still counts Luna when it takes over after a skip", async () => {
    settle(LIMIT);
    mocks.streamCompletion.mockRejectedValueOnce(
      new UpstreamProviderError("402", { cause: { status: 402 } }),
    );

    expect(await draw()).toMatchObject({ status: "complete" });
    expect(asked()).toEqual(["sarvam", "openai"]);
    expect(trips).toEqual(["early read", "hold", "settle"]);
    expect([settled(), held()]).toEqual([LIMIT + LUNA_USES, 0]);
    expect(finished()).toMatchObject([
      {
        fallback_from: "sarvam",
        free_tokens_first: "used_up",
        free_tokens_hold_skipped: true,
        quota_committed_tokens: LUNA_USES,
      },
    ]);
  });

  it("gives the last tokens to one of two racing runs", async () => {
    settle(LIMIT - REQUEST);
    let most = 0;
    mocks.streamCompletion.mockImplementation(
      ((answer) => async (params: unknown) => {
        most = Math.max(most, settled() + held());
        // Nothing is settled until both have asked.
        while (trips.filter((trip) => trip === "hold").length < 2)
          await new Promise((resolve) => setTimeout(resolve, 1));
        return answer?.(params);
      })(mocks.streamCompletion.getMockImplementation()),
    );

    await Promise.all([draw(), draw()]);
    expect(asked().sort()).toEqual(["openai", "sarvam"]);
    expect(trips.filter((trip) => trip === "hold")).toHaveLength(2);
    expect(most).toBe(LIMIT);
    expect([settled(), held()]).toEqual([LIMIT - REQUEST + LUNA_USES, 0]);
  });

  it.each<[string, () => Promise<Response>]>([
    ["unreachable", () => Promise.reject(new Error("Network down"))],
    ["refused", async () => new Response("no", { status: 503 })],
    ["not JSON", async () => new Response("<html>")],
    ["an error", async () => Response.json({ error: "State unavailable" })],
    ["empty", async () => Response.json(null)],
    ["not a count", async () => Response.json({ result: "9500000x" })],
    ["infinite", async () => Response.json({ result: "Infinity" })],
    ["a list", async () => Response.json({ result: ["9500000"] })],
  ])("asks for the hold when the early read is %s", async (_name, answer) => {
    settle(5_000);
    answerEarlyRead = answer;

    await draw();
    expect(asked()).toEqual(["openai"]);
    expect(trips).toEqual(["early read", "hold", "settle"]);
    expect([settled(), held()]).toEqual([5_000 + LUNA_USES, 0]);
  });

  it("does not wait for a slow early read, or trip over its late failure", async () => {
    settle(LIMIT);
    let fail!: (error: Error) => void;
    answerEarlyRead = () =>
      new Promise((_, reject) => {
        fail = reject;
      });

    expect(await draw()).toMatchObject({ status: "complete" });
    expect(trips).toEqual(["early read", "hold"]);
    expect(settled()).toBe(LIMIT);
    expect(finished()).toMatchObject([
      { free_tokens_first: "used_up", free_tokens_hold_skipped: false },
    ]);

    // The same when the run is over before the read is.
    mocks.getGithubData.mockRejectedValueOnce(new Error("Not found."));
    expect(await draw()).toMatchObject({ status: "error" });
    // An unhandled rejection here fails the test run.
    fail(new Error("Timed out"));
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

  it("holds on the new day when midnight UTC passes after the early read", async () => {
    vi.setSystemTime(Date.parse("2026-12-24T23:59:59Z"));
    settle(LIMIT);
    whileGithubIsRead = () =>
      vi.setSystemTime(Date.parse("2026-12-25T00:00:01Z"));

    await draw();
    expect(asked()).toEqual(["openai"]);
    expect(trips).toEqual(["early read", "hold", "settle"]);
    expect([settled(TODAY), settled(TOMORROW)]).toEqual([LIMIT, LUNA_USES]);
  });

  it("never reads early with a visitor's key or in free-only mode", async () => {
    settle(LIMIT);
    mocks.resolveRequestCredentials.mockResolvedValue({ apiKey: "sk-user" });
    await draw();
    expect(asked()).toEqual(["openai"]);
    expect(trips).toEqual([]);

    mocks.resolveRequestCredentials.mockResolvedValue({});
    mocks.readComplimentaryMode.mockResolvedValue(true);
    await draw();
    expect(asked()).toEqual(["openai", "sarvam"]);
    expect(trips).toEqual(["hold"]);
    expect([settled(), held()]).toEqual([LIMIT, 0]);
  });

  it("drops the early read for a private repository", async () => {
    settle(LIMIT);
    isPrivate = true;
    mocks.resolveRequestCredentials.mockResolvedValue({ githubPat: "ghp_x" });

    await draw();
    expect(asked()).toEqual(["sarvam"]);
    expect(trips).toEqual(["early read"]);
    expect(settled()).toBe(LIMIT);
    expect(finished()).toMatchObject([
      { free_tokens_first: null, free_tokens_hold_skipped: false },
    ]);
  });
});
