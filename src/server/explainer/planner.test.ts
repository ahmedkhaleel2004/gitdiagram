import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { readControls } = vi.hoisted(() => ({ readControls: vi.fn() }));
vi.mock("~/server/admin/controls", () => ({ readControls }));

import { canGenerateVideos } from "./config";
import { choosePlanner, premiumPlanner } from "./planner";

const OPUS = { model: "claude-opus-5-6", effort: "medium" };
const HAIKU = { model: "claude-haiku-5-5", effort: "medium" };
const SOL = { model: "gpt-6.2-sol", effort: "medium" };
const SONNET = { model: "claude-sonnet-5-6", effort: "medium" };
// Sonnet writes the script and Haiku designs the scenes; Opus writes if Sonnet fails.
const STANDARD = { ...SONNET, designer: HAIKU, fallback: OPUS };
// With VIDEO_PREMIUM_OPUS_DESIGNS=1 (set by choose(), so the routing shows):
// Opus writes and designs.
const PREMIUM = OPUS;

beforeEach(() => {
  readControls.mockResolvedValue({ freeDiagramsOnly: false });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function choose(overrides: Partial<Parameters<typeof choosePlanner>[0]> = {}) {
  vi.stubEnv("OPENAI_API_KEY", "sk-test");
  vi.stubEnv("VIDEO_PREMIUM_OPUS_DESIGNS", "1");
  return choosePlanner({
    operator: false,
    stars: 100,
    priority: false,
    takePremium: vi.fn(async () => ({ refund: vi.fn(async () => undefined) })),
    ...overrides,
  });
}

describe("choosing the video planner", () => {
  it("gives everyone else the standard planner without touching the premium count", async () => {
    const takePremium = vi.fn();
    const choice = await choose({ takePremium });
    expect(choice.planner).toEqual(STANDARD);
    expect(takePremium).not.toHaveBeenCalled();
  });

  it("never puts an OpenAI model behind a film unless one is named", async () => {
    expect((await choose()).planner).toEqual(STANDARD);
    vi.stubEnv("VIDEO_FALLBACK_MODEL", "gpt-6.2-sol");
    expect((await choose()).planner).toEqual({ ...STANDARD, fallback: SOL });
    expect((await choose({ stars: 10_000 })).planner).toEqual({
      ...PREMIUM,
      fallback: SOL,
    });
  });

  it("leaves a named OpenAI stand-in out while its credit is kept for the free diagrams", async () => {
    vi.stubEnv("VIDEO_FALLBACK_MODEL", "gpt-6.2-sol");
    readControls.mockResolvedValue({ freeDiagramsOnly: true });
    expect((await choose()).planner).toEqual({ ...SONNET, designer: HAIKU });
    const premium = await choose({ priority: true });
    expect(premium.planner).toEqual(PREMIUM);
    expect(premium.refund).toBeTypeOf("function");
  });

  it("gives a priority visitor Opus while their premium video lasts", async () => {
    const first = await choose({ priority: true });
    expect(first.planner).toEqual(PREMIUM);
    expect(first.refund).toBeTypeOf("function");
    const later = await choose({
      priority: true,
      takePremium: vi.fn(async () => null),
    });
    expect(later.planner).toEqual(STANDARD);
  });

  it("has Opus write a bought video", async () => {
    const takePremium = vi.fn();
    expect((await choose({ bought: true, takePremium })).planner).toEqual(
      PREMIUM,
    );
    expect(takePremium).not.toHaveBeenCalled();
  });

  it("gives the operator Opus at high effort in every role only when asked", async () => {
    const takePremium = vi.fn();
    const all = { model: "claude-opus-5-6", effort: "high" };
    expect(
      (await choose({ operator: true, allOpus: true, takePremium })).planner,
    ).toEqual(all);
    expect(
      (await choose({ stars: 10_000, allOpus: true, takePremium })).planner,
    ).toEqual(PREMIUM);
    expect(takePremium).not.toHaveBeenCalled();
  });

  it("makes popular repositories and the operator's videos with Opus", async () => {
    const takePremium = vi.fn();
    expect((await choose({ stars: 10_000, takePremium })).planner).toEqual(
      PREMIUM,
    );
    expect((await choose({ operator: true, takePremium })).planner).toEqual(
      PREMIUM,
    );
    expect(takePremium).not.toHaveBeenCalled();
  });

  it("never gives a visitor from a limited country Opus alone", async () => {
    const takePremium = vi.fn();
    const choice = await choose({
      stars: 50_000,
      priority: true,
      standardOnly: true,
      takePremium,
    });
    expect(choice.planner).toEqual(STANDARD);
    expect(takePremium).not.toHaveBeenCalled();
  });

  it("falls back to the standard planner when the premium count cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const choice = await choose({
      priority: true,
      takePremium: vi.fn(async () => {
        throw new Error("redis down");
      }),
    });
    expect(choice.planner).toEqual(STANDARD);
  });

  it("lets one model write and design the standard films when configured", async () => {
    vi.stubEnv("VIDEO_STANDARD_MODEL", "gpt-6.2-sol");
    vi.stubEnv("VIDEO_STANDARD_DIRECTOR_MODEL", "gpt-6.2-sol");
    expect((await choose()).planner).toEqual(SOL);
  });

  it("has Haiku design premium films by default", () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    expect(premiumPlanner()).toEqual({
      ...OPUS,
      designer: HAIKU,
      fallback: SONNET,
    });
  });

  it("needs no stand-in when Sol designs under Claude: Sol already takes over", async () => {
    vi.stubEnv("VIDEO_STANDARD_MODEL", "gpt-6.2-sol");
    expect((await choose()).planner).toEqual({ ...SONNET, designer: SOL });
  });

  it("gives Opus no stand-in without an OpenAI key", () => {
    vi.stubEnv("VIDEO_FALLBACK_MODEL", "gpt-6.2-sol");
    vi.stubEnv("VIDEO_PREMIUM_OPUS_DESIGNS", "1");
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(premiumPlanner()).toEqual(OPUS);
  });

  it("lets Sol make premium films alone when it is the premium model", () => {
    vi.stubEnv("VIDEO_PLANNER_MODEL", "gpt-6.2-sol");
    vi.stubEnv("VIDEO_STANDARD_MODEL", "gpt-6.2-sol");
    expect(premiumPlanner()).toEqual(SOL);
  });
});

describe("whether videos can be made", () => {
  const keys = (anthropic: string, openai: string) => {
    vi.stubEnv("ANTHROPIC_API_KEY", anthropic);
    vi.stubEnv("OPENAI_API_KEY", openai);
    vi.stubEnv("VIDEO_VERTEX_CREDENTIALS", "{}");
  };

  it("needs the key of every configured model's provider", () => {
    keys("sk-ant", "sk-test");
    expect(canGenerateVideos()).toBe(true);
    keys("", "sk-test");
    expect(canGenerateVideos()).toBe(false);
  });

  it("needs no Claude key when every model is a GPT", () => {
    keys("", "sk-test");
    vi.stubEnv("VIDEO_PLANNER_MODEL", "gpt-6.2-sol");
    vi.stubEnv("VIDEO_STANDARD_MODEL", "gpt-6.2-sol");
    vi.stubEnv("VIDEO_STANDARD_DIRECTOR_MODEL", "gpt-6.2-sol");
    expect(canGenerateVideos()).toBe(true);
  });
});
