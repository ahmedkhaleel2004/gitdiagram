// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { evaluate } from "../../../workers/state/src/scripts";
import type * as Cancellation from "./cancellation";
import type * as RateLimit from "./rate-limit";

const mocks = vi.hoisted(() => ({
  consumeInfrastructureRateLimit: vi.fn(),
  consumeRateLimit: vi.fn(),
  getClientIp: vi.fn(),
  refundInfrastructureRateLimit: vi.fn(),
  refundRateLimit: vi.fn(),
  registerActiveGeneration: vi.fn(),
  resolveRequestCredentials: vi.fn(),
  unregisterActiveGeneration: vi.fn(),
}));

vi.mock("./cancellation", () => ({
  registerActiveGeneration: mocks.registerActiveGeneration,
  unregisterActiveGeneration: mocks.unregisterActiveGeneration,
}));
vi.mock("./rate-limit", () => ({
  consumeGenerationInfrastructureRateLimit:
    mocks.consumeInfrastructureRateLimit,
  consumeGenerationRateLimit: mocks.consumeRateLimit,
  getGenerationInfrastructureRateLimitMessage: vi.fn(
    (seconds: number) => `Retry infrastructure in ${seconds} seconds.`,
  ),
  getGenerationRateLimitMessage: vi.fn(
    (seconds: number) => `Retry in ${seconds} seconds.`,
  ),
  refundGenerationInfrastructureRateLimit: mocks.refundInfrastructureRateLimit,
  refundGenerationRateLimit: mocks.refundRateLimit,
}));
vi.mock("~/server/http/client-ip", () => ({
  getClientIp: mocks.getClientIp,
}));
vi.mock("~/server/http/request-credentials", () => ({
  resolveRequestCredentials: mocks.resolveRequestCredentials,
}));

import { admitGenerationRequest } from "./request-admission";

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

describe("admitGenerationRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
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
    mocks.getClientIp.mockReturnValue("203.0.113.10");
    mocks.refundRateLimit.mockResolvedValue(undefined);
    mocks.registerActiveGeneration.mockResolvedValue(true);
    mocks.resolveRequestCredentials.mockImplementation(
      async (
        _request: Request,
        explicit: { apiKey?: string; githubPat?: string },
      ) => explicit,
    );
  });

  it("charges an operator back-fill run to no address bucket", async () => {
    vi.stubEnv("CRON_SECRET", "operator-secret");
    try {
      const result = await admitGenerationRequest(
        request({}, { Authorization: "Bearer operator-secret" }),
      );

      expect(result.admitted).toBe(true);
      expect(mocks.getClientIp).not.toHaveBeenCalled();
      expect(mocks.consumeInfrastructureRateLimit).toHaveBeenCalledWith(
        expect.objectContaining({ clientIp: null }),
      );
      expect(mocks.consumeRateLimit).toHaveBeenCalledWith(
        expect.objectContaining({ clientIp: null }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("limits a caller whose bearer token is not CRON_SECRET by address", async () => {
    vi.stubEnv("CRON_SECRET", "operator-secret");
    try {
      await admitGenerationRequest(
        request({}, { Authorization: "Bearer operator-secreT" }),
      );

      expect(mocks.consumeRateLimit).toHaveBeenCalledWith(
        expect.objectContaining({ clientIp: "203.0.113.10" }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("admits a complimentary caller with normalized request context", async () => {
    const result = await admitGenerationRequest(request());

    expect(result).toMatchObject({
      admitted: true,
      value: {
        username: "openai",
        repo: "openai-node",
        cancellationRegistered: false,
      },
    });
    if (result.admitted) {
      expect(result.value.sessionId).toEqual(expect.any(String));
    }
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
    expect(mocks.consumeInfrastructureRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
  });

  it("still infrastructure-limits a caller using their own model key", async () => {
    mocks.resolveRequestCredentials.mockResolvedValue({ apiKey: "sk-user" });

    const result = await admitGenerationRequest(request());

    expect(result.admitted).toBe(true);
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.consumeInfrastructureRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
  });

  it("returns the limiter response", async () => {
    mocks.consumeRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 900,
      consumed: true,
    });

    const result = await admitGenerationRequest(request());

    expect(result.admitted).toBe(false);
    if (!result.admitted) {
      expect(result.response.status).toBe(429);
      expect(result.response.headers.get("retry-after")).toBe("900");
      await expect(result.response.json()).resolves.toMatchObject({
        error_code: "RATE_LIMITED",
      });
    }
    expect(mocks.registerActiveGeneration).not.toHaveBeenCalled();
  });

  it("refunds the limiter when cancellation registration is unavailable", async () => {
    mocks.registerActiveGeneration.mockRejectedValue(new Error("Redis down"));

    const result = await admitGenerationRequest(
      request({
        session_id: "550e8400-e29b-41d4-a716-446655440000",
        cancel_token: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      }),
    );

    expect(result.admitted).toBe(false);
    if (!result.admitted) {
      expect(result.response.status).toBe(503);
    }
    expect(mocks.refundRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
    expect(mocks.refundInfrastructureRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
  });

  it("refunds the limiter when the requested session already exists", async () => {
    mocks.registerActiveGeneration.mockResolvedValue(false);

    const result = await admitGenerationRequest(
      request({
        session_id: "550e8400-e29b-41d4-a716-446655440000",
        cancel_token: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      }),
    );

    expect(result.admitted).toBe(false);
    if (!result.admitted) {
      expect(result.response.status).toBe(409);
      await expect(result.response.json()).resolves.toMatchObject({
        error_code: "SESSION_CONFLICT",
      });
    }
    expect(mocks.refundRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
    expect(mocks.refundInfrastructureRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ clientIp: "203.0.113.10" }),
    );
  });

  it("rejects infrastructure abuse even when a model key is present", async () => {
    mocks.resolveRequestCredentials.mockResolvedValue({
      apiKey: "not-validated",
    });
    mocks.consumeInfrastructureRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 600,
      consumed: true,
    });

    const result = await admitGenerationRequest(request());

    expect(result.admitted).toBe(false);
    if (!result.admitted) {
      expect(result.response.status).toBe(429);
    }
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
    expect(mocks.registerActiveGeneration).not.toHaveBeenCalled();
  });

  it("rejects invalid transport input before resolving credentials", async () => {
    const invalidRequest = new Request(
      "https://gitdiagram.com/api/generate/stream",
      {
        method: "POST",
        body: "{}",
      },
    );

    const result = await admitGenerationRequest(invalidRequest);

    expect(result.admitted).toBe(false);
    if (!result.admitted) {
      expect(result.response.status).toBe(415);
    }
    expect(mocks.resolveRequestCredentials).not.toHaveBeenCalled();
  });
});
mocks.refundInfrastructureRateLimit.mockResolvedValue(undefined);

describe("admission's trips to the state store", () => {
  const SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
  const CANCEL_TOKEN = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
  const NOW = Date.parse("2026-01-01T00:30:00Z");
  const WINDOW = NOW / 1000 - 1_800;
  const NETWORK = `ratelimit:v2:generate-infrastructure:203.0.113.10:${WINDOW}`;
  const GENERATION = `ratelimit:v2:generate:203.0.113.10:${WINDOW}`;
  const ACTIVE = `generation:active:${SESSION_ID}`;
  const withSession = { session_id: SESSION_ID, cancel_token: CANCEL_TOKEN };

  /** What the store holds, run by the state worker's own script handlers. */
  let stored: Map<string, string>;
  /** The keys each trip touched, in order. */
  let trips: string[][];
  let failingKey: string | null;
  let outage: "before running" | "after running" | null;

  function call(name: string, ...args: (string | number)[]) {
    const key = String(args[0]);
    const value = stored.get(key) ?? null;
    switch (name) {
      case "GET":
        return value;
      case "INCR":
      case "DECR":
        stored.set(key, String(Number(value) + (name === "INCR" ? 1 : -1)));
        return Number(stored.get(key));
      case "SET":
        if (args.includes("NX") && value !== null) return null;
        stored.set(key, String(args[1]));
        return "OK";
      case "DEL":
        return args.filter((k) => stored.delete(String(k))).length;
      case "TTL":
        return 900;
      case "EXPIRE":
        return 1;
    }
    throw new Error(`Unexpected ${name}`);
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("ALLOW_LIVE_STORAGE_IN_TESTS", "1");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://state.test");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test");
    stored = new Map();
    trips = [];
    failingKey = null;
    outage = null;

    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as unknown[];
      const pipeline = url.endsWith("/pipeline");
      const commands = (pipeline ? body : [body]) as string[][];
      trips.push(commands.map((command) => command[3]!));
      if (outage === "before running") throw new Error("Network down");
      const replies = commands.map(([, script, count, ...rest]) => {
        const values = rest.map(String);
        if (values[0] === failingKey) return { error: "State command failed" };
        const keys = values.slice(0, Number(count));
        const args = values.slice(Number(count));
        return { result: evaluate(call, script!, keys, args) };
      });
      if (outage) throw new DOMException("Timed out", "TimeoutError");
      return Response.json(pipeline ? replies : replies[0]);
    });

    const limits = await vi.importActual<typeof RateLimit>("./rate-limit");
    const sessions =
      await vi.importActual<typeof Cancellation>("./cancellation");
    mocks.consumeInfrastructureRateLimit.mockImplementation(
      limits.consumeGenerationInfrastructureRateLimit,
    );
    mocks.consumeRateLimit.mockImplementation(
      limits.consumeGenerationRateLimit,
    );
    mocks.refundInfrastructureRateLimit.mockImplementation(
      limits.refundGenerationInfrastructureRateLimit,
    );
    mocks.refundRateLimit.mockImplementation(limits.refundGenerationRateLimit);
    mocks.registerActiveGeneration.mockImplementation(
      sessions.registerActiveGeneration,
    );
    mocks.unregisterActiveGeneration.mockImplementation(
      sessions.unregisterActiveGeneration,
    );
    mocks.getClientIp.mockReturnValue("203.0.113.10");
    mocks.resolveRequestCredentials.mockImplementation(
      async (_request: Request, explicit: object) => explicit,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function admit(body: Record<string, unknown> = withSession) {
    const result = await admitGenerationRequest(request(body));
    if (result.admitted) return result.value;
    const { error_code: code } = (await result.response.json()) as {
      error_code: string;
    };
    return { status: result.response.status, code };
  }

  it("takes both limits and registers the session in one trip", async () => {
    await expect(admit()).resolves.toMatchObject({
      cancellationRegistered: true,
      rateLimitedClientIp: "203.0.113.10",
      rateLimitedWindowStartSeconds: WINDOW,
    });
    expect(trips).toEqual([[NETWORK, GENERATION, ACTIVE]]);
    expect(Object.fromEntries(stored)).toEqual({
      [NETWORK]: "1",
      [GENERATION]: "1",
      [ACTIVE]: CANCEL_TOKEN,
    });
  });

  it("gives back the generation and the session when the network limit refuses", async () => {
    stored.set(NETWORK, "60").set(GENERATION, "3");

    await expect(admit()).resolves.toEqual({
      status: 429,
      code: "RATE_LIMITED",
    });
    expect(trips.slice(1)).toEqual([[GENERATION, ACTIVE]]);
    expect(Object.fromEntries(stored)).toEqual({
      [NETWORK]: "61",
      [GENERATION]: "3",
    });
  });

  it("gives back the network slot and the session when the generation limit refuses", async () => {
    stored.set(NETWORK, "20").set(GENERATION, "8");

    await expect(admit()).resolves.toEqual({
      status: 429,
      code: "RATE_LIMITED",
    });
    expect(trips.slice(1)).toEqual([[NETWORK, ACTIVE]]);
    expect(Object.fromEntries(stored)).toEqual({
      [NETWORK]: "20",
      [GENERATION]: "9",
    });
  });

  it("gives back both limits on a replayed session and leaves the running one registered", async () => {
    await admit();
    trips = [];

    await expect(admit()).resolves.toEqual({
      status: 409,
      code: "SESSION_CONFLICT",
    });
    expect(trips).toEqual([
      [NETWORK, GENERATION, ACTIVE],
      [NETWORK, GENERATION],
    ]);
    expect(Object.fromEntries(stored)).toEqual({
      [NETWORK]: "1",
      [GENERATION]: "1",
      [ACTIVE]: CANCEL_TOKEN,
    });
  });

  it("leaves a running session registered when a limit refuses its replay", async () => {
    stored.set(GENERATION, "8").set(ACTIVE, CANCEL_TOKEN);

    await expect(admit()).resolves.toMatchObject({ status: 429 });
    expect(trips).toEqual([[NETWORK, GENERATION, ACTIVE], [NETWORK]]);
    expect(stored.get(ACTIVE)).toBe(CANCEL_TOKEN);
  });

  it("gives back both limits when only the registration fails", async () => {
    failingKey = ACTIVE;

    await expect(admit()).resolves.toEqual({
      status: 503,
      code: "CANCELLATION_UNAVAILABLE",
    });
    expect(trips.slice(1)).toEqual([[NETWORK, GENERATION]]);
    expect(Object.fromEntries(stored)).toEqual({
      [NETWORK]: "0",
      [GENERATION]: "0",
    });
  });

  it.each(["before running", "after running"] as const)(
    "refuses a cancellable run when the trip fails %s, and undoes nothing it cannot know",
    async (when) => {
      outage = when;

      await expect(admit()).resolves.toEqual({
        status: 503,
        code: "CANCELLATION_UNAVAILABLE",
      });
      expect(trips).toEqual([[NETWORK, GENERATION, ACTIVE]]);
    },
  );

  it("admits a run without a cancel token when the trip fails", async () => {
    outage = "before running";

    await expect(admit({})).resolves.toMatchObject({
      cancellationRegistered: false,
      rateLimitedClientIp: null,
    });
    expect(trips).toEqual([[NETWORK, GENERATION]]);
  });

  it.each([NETWORK, GENERATION])(
    "admits and registers when only %s fails",
    async (key) => {
      failingKey = key;

      await expect(admit()).resolves.toMatchObject({
        cancellationRegistered: true,
        rateLimitedClientIp: key === GENERATION ? null : "203.0.113.10",
      });
      expect(trips).toHaveLength(1);
      expect(stored.get(ACTIVE)).toBe(CANCEL_TOKEN);
    },
  );

  it("leaves the generation limit out for a visitor's own key", async () => {
    mocks.resolveRequestCredentials.mockResolvedValue({ apiKey: "sk-user" });

    await expect(admit()).resolves.toMatchObject({ rateLimitedClientIp: null });
    expect(trips).toEqual([[NETWORK, ACTIVE]]);
  });

  it("asks for no limit without a client address, and makes no trip with nothing to ask", async () => {
    mocks.getClientIp.mockReturnValue(null);

    await expect(admit()).resolves.toMatchObject({
      cancellationRegistered: true,
    });
    await expect(admit({})).resolves.toMatchObject({
      cancellationRegistered: false,
    });
    expect(trips).toEqual([[ACTIVE]]);
  });
});
