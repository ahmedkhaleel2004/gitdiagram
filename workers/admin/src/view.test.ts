import { describe, expect, it } from "bun:test";

import type {
  AdminState,
  LiveVisitor,
} from "../../../src/features/admin/types";
import type { VisibilityReport } from "../../../src/features/admin/visibility";
import { EMPTY_SITE } from "../../../src/features/admin/live-link";
import { utcMidnight } from "./money";
import { quoteOf, searchView, type SearchView } from "./search";
import { liveView, stateView } from "./view";

const NOW = Date.parse("2026-11-30T12:00:00Z");

function visitor(id: string, extra: Partial<LiveVisitor> = {}): LiveVisitor {
  return {
    id,
    b: id,
    p: "/",
    v: 1,
    h: 0,
    z: "",
    iz: "",
    d: "d",
    c: "US",
    r: "CA",
    ct: "San Francisco",
    la: null,
    lo: null,
    ref: "",
    t: NOW - 60_000,
    ...extra,
  };
}

describe("the live view", () => {
  it("counts people once per browser, and who is looking", () => {
    const site = {
      ...EMPTY_SITE,
      visitors: {
        a: visitor("a"),
        // A second tab of the same browser, in the background.
        a2: visitor("a2", { b: "a", v: 0, h: NOW - 10_000 }),
        b: visitor("b", { v: 0, h: NOW - 30_000, d: "m", c: "IN", r: "" }),
        // Out of view for longer than two minutes: not here any more.
        c: visitor("c", { v: 0, h: NOW - 5 * 60_000 }),
      },
    };
    const view = liveView(site, "cities", NOW);
    expect(view.people).toBe(2);
    expect(view.looking).toBe(1);
    expect(view.phones).toBe(1);
    expect(view.priority).toBe(1);
    expect(view.tabs).toBe(4);
    expect(view.countries.map((c) => c.code).sort()).toEqual(["IN", "US"]);
  });

  it("drops a diagram that outlived the site's time limit", () => {
    const job = (id: string, kind: string, minutes: number) => ({
      id,
      kind,
      label: id,
      started: NOW - minutes * 60_000,
    });
    const site = {
      ...EMPTY_SITE,
      jobs: [
        job("fresh", "diagram", 1),
        job("lost", "diagram", 8),
        job("video", "video", 8),
      ],
    };
    expect(liveView(site, "cities", NOW).jobs.map((j) => j.id)).toEqual([
      "fresh",
      "video",
    ]);
  });

  it("describes the feed in plain words, without numeric regions", () => {
    const site = {
      ...EMPTY_SITE,
      events: [
        {
          id: 1,
          at: NOW,
          kind: "diagram.started",
          repo: "acme/app",
          city: "Tanza",
          region: "40",
          country: "PH",
        },
      ],
    };
    const [line] = liveView(site, "cities", NOW).feed;
    expect(line?.title).toBe("Diagram started");
    expect(line?.detail).toContain("Tanza, PH");
    expect(line?.repo).toBe("acme/app");
  });
});

describe("the state view", () => {
  it("keeps the presence token out and works out the credit left", () => {
    const state = {
      now: NOW,
      controls: {} as AdminState["controls"],
      controlsUnreadable: false,
      video: null,
      voicePausedUntil: null,
      voiceCreditUsd: 12,
      claudeCredit: { setUsd: 200, setAt: NOW - 1000, spentUsd: 5 },
      diagramQuota: null,
      mcp: null,
      presence: { url: "wss://example", token: "secret" },
      deployment: { commit: "abc" },
    } satisfies AdminState;
    const view = stateView(state);
    expect(JSON.stringify(view)).not.toContain("secret");
    expect(view.claude).toMatchObject({ leftUsd: 195 });
    expect(view.presence).toBe(true);
  });
});

describe("the search view", () => {
  it("groups gaps that share one fix, biggest first", () => {
    const gap = (text: string, fix: string) => ({
      promptId: text,
      group: "situation" as const,
      text,
      missedBy: [],
      namedBy: [],
      page: "/visualize-codebase",
      diagnosis: "inaccessible page" as const,
      fix,
      citedInstead: [],
      competitors: [],
    });
    const view = searchView(null, {
      history: [],
      latest: {
        week: "2026-11-23",
        startedAt: "",
        finishedAt: "x",
        costUsd: 1,
        prompts: 3,
        models: {},
        engines: {} as never,
        covered: 0,
        gaps: [gap("a", "fix one"), gap("b", "fix two"), gap("c", "fix two")],
        topCited: [],
        topHosts: [],
        competitors: [],
      },
    });
    expect(
      view.weekly?.groups.map((g) => g.questions.map((q) => q.text)),
    ).toEqual([["b", "c"], ["a"]]);
  });
});

describe("a search report the site could only half read", () => {
  const before = {
    daily: { date: "2026-12-01" },
    weekly: { week: "2026-11-30" },
    crawlers: { days: 14 },
  } as SearchView;
  const agents = [{ date: "2026-12-02", families: {}, surfaces: {} }];
  const panel = { latest: null, history: [] };
  const read = (report: VisibilityReport) => searchView(report, panel, before);

  it("keeps the last AI answers when only those failed", () => {
    const view = read({ summaries: null, latest: null, agents });
    expect(view.daily).toEqual(before.daily);
    expect(view.crawlers?.days).toBe(1);
  });

  it("keeps the last crawler counts when only those failed", () => {
    const view = read({ summaries: [], latest: null, agents: null });
    expect(view.daily).toBeNull();
    expect(view.crawlers).toEqual(before.crawlers);
  });

  it("shows what was read when everything was", () => {
    const view = read({ summaries: [], latest: null, agents });
    expect(view.daily).toBeNull();
    expect(view.weekly).toBeNull();
  });
});

describe("a search report that fails", () => {
  const noRuns = { summaries: [], latest: null, agents: null };
  const daily = { date: "2026-12-01" } as NonNullable<SearchView["daily"]>;

  it("is not the same as one with no runs yet", () => {
    const panel = { history: [], latest: null };
    expect(searchView(noRuns, panel).unread).toEqual([]);
    expect(searchView(null, panel).unread).toEqual(["daily"]);
    expect(searchView(noRuns, null).unread).toEqual(["weekly"]);
  });

  it("keeps its last answer when there is one", () => {
    const before = { ...searchView(noRuns, null), daily };
    const view = searchView(null, null, before);
    expect(view.daily).toBe(daily);
    expect(view.unread).toEqual(["weekly"]);
  });
});

describe("the weekly panel", () => {
  it("shows the last week that asked an assistant", () => {
    const week = (date: string, chatgpt: number, claude: number) => ({
      week: date,
      costUsd: 1,
      engines: Object.fromEntries(
        [
          ["chatgpt", chatgpt],
          ["claude", claude],
        ].map(([engine, mentioned]) => [
          engine,
          {
            asked: Number(mentioned) ? 100 : 0,
            answered: Number(mentioned) ? 100 : 0,
            mentioned,
          },
        ]),
      ) as never,
    });
    const view = searchView(null, {
      latest: {
        ...week("2027-01-11", 0, 35),
        startedAt: "",
        finishedAt: "x",
        prompts: 100,
        models: {},
        covered: 0,
        gaps: [],
        topCited: [],
        topHosts: [],
        competitors: [],
      },
      history: [week("2027-01-04", 21, 33), week("2026-12-07", 25, 30)],
    });
    expect(view.weekly!.engines.slice(0, 2)).toMatchObject([
      { label: "ChatGPT", named: 0.21, week: "2027-01-04", lastWeek: 0.25 },
      { label: "Claude", named: 0.35, week: "2027-01-11", lastWeek: 0.33 },
    ]);
  });
});

describe("the daily questions", () => {
  const run = (date: string, marks: Record<string, string>) => ({
    date,
    ranAt: "",
    durationMs: 0,
    costUsd: 0,
    models: { openai: "", anthropic: "" },
    prompts: ["a", "b"],
    variants: {} as never,
    marks: {
      "openai:search": "00",
      "openai:memory": "00",
      "anthropic:search": "00",
      "anthropic:memory": "00",
      ...marks,
    },
    competitors: [],
  });
  const answer = (promptId: string, variant: string, text: string) => ({
    variant,
    promptId,
    prompt: `Question ${promptId}?`,
    mentioned: /gitdiagram/i.test(text),
    cited: false,
    inSources: false,
    position: /gitdiagram/i.test(text) ? 2 : null,
    tools: [],
    text,
    citations: [],
    costUsd: 0,
  });

  it("shows each question, the most named first, oldest day first", () => {
    const view = searchView(
      {
        summaries: [
          run("2026-12-02", { "anthropic:search": "01" }),
          run("2026-12-01", {
            "anthropic:search": "02",
            "openai:search": "-1",
          }),
        ],
        latest: {
          date: "2026-12-02",
          answers: [
            answer(
              "b",
              "anthropic:search",
              "Intro\n- **GitDiagram** ([site](https://gitdiagram.com)): a diagram.",
            ),
            answer("a", "anthropic:search", "Nothing here."),
          ] as never,
        },
        agents: null,
      },
      null,
    );
    const [first, second] = view.daily!.questions;
    expect(first!.id).toBe("b");
    expect(first!.text).toBe("Question b?");
    expect(first!.hits).toBe(3);
    const claude = first!.variants[2]!;
    expect(claude.label).toBe("Claude · search");
    expect(claude.days).toBe("21");
    expect(claude.named).toBe(2);
    expect(claude.latest).toEqual({
      place: 2,
      quote: "GitDiagram (site): a diagram.",
    });
    expect(first!.variants[0]!.days).toBe("10");
    expect(second!.variants[2]!.latest).toEqual({ place: null, quote: null });
    expect(second!.variants[0]!.latest).toBeNull();
  });

  it("cuts a long line at a word", () => {
    const quote = quoteOf(`GitDiagram ${"word ".repeat(100)}`)!;
    expect(quote.length).toBeLessThanOrEqual(281);
    expect(quote.endsWith("word…")).toBe(true);
  });
});

describe("money", () => {
  it("counts today from midnight UTC, like the site's budget", () => {
    expect(utcMidnight(Date.parse("2026-11-30T23:59:00Z"))).toBe(
      Date.parse("2026-11-30T00:00:00Z"),
    );
  });
});
