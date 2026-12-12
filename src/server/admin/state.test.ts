import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getMcpUsage: vi.fn(),
  readClaudeCredit: vi.fn(),
  voiceCreditUsd: vi.fn(),
  readControlsForDisplay: vi.fn(),
}));

vi.mock("~/server/admin/claude-credit", () => ({
  readClaudeCredit: mocks.readClaudeCredit,
}));
vi.mock("~/server/admin/controls", () => ({
  readControlsForDisplay: mocks.readControlsForDisplay,
}));
vi.mock("~/server/admin/live-events", () => ({
  createPresenceToken: () => null,
  presenceSocketUrl: () => null,
}));
vi.mock("~/server/explainer/limits", () => ({
  videoUsageToday: async () => null,
}));
vi.mock("~/server/explainer/voice", () => ({
  voiceCreditUsd: mocks.voiceCreditUsd,
  voicePausedUntil: async () => null,
}));
vi.mock("~/server/generate/complimentary-gate", () => ({
  readComplimentaryUsageToday: async () => null,
}));
vi.mock("~/server/mcp/usage", () => ({
  getMcpUsage: mocks.getMcpUsage,
}));

const CONTROLS = { videoAudience: "priority", videosPaused: false };
const never = () => new Promise<never>(() => undefined);

/** A fresh instance: no balance cached from another test. */
const load = async () => {
  vi.resetModules();
  return (await import("./state")).readAdminState;
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getMcpUsage.mockImplementation(async (n: number) =>
    [
      { calls: 4, clients: { "claude-code": 2, cursor: 1 } },
      { calls: 6, clients: { cursor: 3 } },
    ].slice(0, n),
  );
  mocks.readControlsForDisplay.mockResolvedValue({
    controls: CONTROLS,
    unreadable: false,
  });
  mocks.readClaudeCredit.mockResolvedValue({
    setUsd: 50,
    setAt: 1,
    spentUsd: 5,
  });
  mocks.voiceCreditUsd.mockResolvedValue(12.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** Reads the state, moving the clock on so deadlines can pass. */
async function read(readAdminState: Awaited<ReturnType<typeof load>>) {
  const state = readAdminState();
  await vi.advanceTimersByTimeAsync(3_000);
  return state;
}

describe("the dashboard's state", () => {
  it("sums agents' MCP calls for today and the week, clients most first", async () => {
    const readAdminState = await load();
    expect((await read(readAdminState)).mcp).toEqual({
      today: 4,
      week: 10,
      clients: [
        ["cursor", 4],
        ["claude-code", 2],
      ],
    });
  });

  it("polls only today until UTC midnight, keeping the week intact", async () => {
    vi.setSystemTime(new Date("2026-12-11T23:59:53Z"));
    const state = await load();
    for (let i = 0; i < 4; i++) expect((await read(state)).mcp?.week).toBe(10);
    expect(mocks.getMcpUsage.mock.calls.map(([n]) => n)).toEqual([7, 1, 1, 7]);
  });

  it("shows a slow balance as unreadable instead of holding up the poll", async () => {
    const readAdminState = await load();
    mocks.readClaudeCredit.mockImplementation(never);
    mocks.voiceCreditUsd.mockImplementation(never);
    const state = await read(readAdminState);
    expect(state.claudeCredit).toBe("unreadable");
    expect(state.voiceCreditUsd).toBeNull();
    expect(state.controls).toBe(CONTROLS);
  });

  it("tells a missing admin key from a failed read", async () => {
    const readAdminState = await load();
    mocks.readClaudeCredit.mockResolvedValueOnce(null);
    expect((await read(readAdminState)).claudeCredit).toBe("no-key");
    mocks.readClaudeCredit.mockRejectedValueOnce(new Error("429"));
    expect((await read(readAdminState)).claudeCredit).toBe("unreadable");
    expect((await read(readAdminState)).claudeCredit).toEqual({
      setUsd: 50,
      setAt: 1,
      spentUsd: 5,
    });
  });

  it("asks OpenRouter for the voice balance at most every half minute", async () => {
    const readAdminState = await load();
    expect((await read(readAdminState)).voiceCreditUsd).toBe(12.5);
    mocks.voiceCreditUsd.mockResolvedValue(11);
    expect((await read(readAdminState)).voiceCreditUsd).toBe(12.5);
    expect(mocks.voiceCreditUsd).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await read(readAdminState)).voiceCreditUsd).toBe(11);
  });

  it("keeps a late voice balance for the next poll", async () => {
    const readAdminState = await load();
    let answer!: (usd: number) => void;
    mocks.voiceCreditUsd.mockImplementation(
      () => new Promise<number>((resolve) => (answer = resolve)),
    );
    expect((await read(readAdminState)).voiceCreditUsd).toBeNull();
    answer(9);
    expect((await read(readAdminState)).voiceCreditUsd).toBe(9);
    expect(mocks.voiceCreditUsd).toHaveBeenCalledTimes(1);
  });

  it("says when the switches could not be read", async () => {
    const readAdminState = await load();
    mocks.readControlsForDisplay.mockResolvedValue({
      controls: CONTROLS,
      unreadable: true,
    });
    expect((await read(readAdminState)).controlsUnreadable).toBe(true);
  });
});
