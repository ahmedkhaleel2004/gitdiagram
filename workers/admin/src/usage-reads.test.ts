import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Usage } from "./usage";

const realFetch = globalThis.fetch;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gd-usage-test-"));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

/** A Usage on an empty state directory, with its private readers in reach. */
function start<T>(changed: () => void = () => {}) {
  return new Usage(
    {
      STRIPE_SECRET_KEY: "test",
      POSTHOG_PERSONAL_API_KEY: "test",
    } as ConstructorParameters<typeof Usage>[0],
    dir,
    () => null,
    changed,
  ) as unknown as T;
}

describe("Stripe charges", () => {
  it("reads all of them until that has worked once, then the last 40 days", async () => {
    const usage = start<{
      s: { charges: Record<string, unknown> };
      readStripe(): Promise<void>;
    }>();
    // Two pages, the second one failing at first.
    let broken = true;
    const asked: Array<string | null> = [];
    globalThis.fetch = (async (input: string) => {
      const query = new URL(input).searchParams;
      asked.push(query.get("created[gte]"));
      const second = query.has("starting_after");
      if (second && broken) return new Response("{}", { status: 500 });
      return Response.json({
        data: [
          {
            id: second ? "old" : "new",
            paid: true,
            status: "succeeded",
            amount: 500,
            amount_refunded: 0,
            created: second ? 1_750_000_000 : 1_790_000_000,
            currency: "usd",
            description: "Video",
          },
        ],
        has_more: !second,
      });
    }) as unknown as typeof fetch;

    await expect(usage.readStripe()).rejects.toThrow("500");
    broken = false;
    await usage.readStripe();
    expect(asked).toEqual([null, null, null, null]);
    expect(usage.s.charges).toMatchObject({
      old: [1_750_000_000, 500, 0],
      new: [1_790_000_000, 500, 0],
    });

    asked.length = 0;
    await usage.readStripe();
    expect(Number(asked[0])).toBeGreaterThan(Date.now() / 1000 - 41 * 86_400);
  });
});

describe("PostHog's history", () => {
  type History = {
    s: { hours: { pageviews?: Record<string, number> } };
    errors: Record<string, string>;
    backfilling: Promise<void> | null;
    readHistory(): void;
    guard(source: string, job: () => Promise<void>): Promise<void>;
  };
  const realTimeout = globalThis.setTimeout;
  let retries: Array<() => void>;
  let asked: string[];
  let broken: ((query: string) => boolean) | null;

  beforeEach(() => {
    retries = [];
    asked = [];
    broken = null;
    globalThis.setTimeout = ((job: () => void) => {
      retries.push(job);
      return { unref() {} };
    }) as unknown as typeof setTimeout;
    globalThis.fetch = (async (_: string, init: RequestInit) => {
      const { query } = (
        JSON.parse(init.body as string) as { query: { query: string } }
      ).query;
      asked.push(query);
      return broken?.(query)
        ? Response.json({ detail: "timed out" }, { status: 504 })
        : Response.json({ results: [] });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.setTimeout = realTimeout;
  });

  const calendar = (query: string) => query.includes("toStartOfMonth");
  /** The first moment a query reads from (seconds). */
  const from = (query: string) =>
    Number(/timestamp >= fromUnixTimestamp\((\d+)\)/.exec(query)![1]);

  it("is tried again after a failure, which stays on show until it works", async () => {
    const usage = start<History>();
    broken = (query) => !calendar(query);
    usage.readHistory();
    await usage.backfilling;
    // A good live read doesn't hide it.
    await usage.guard("posthog", async () => {});
    expect(usage.errors["posthog history"]).toContain("timed out");
    expect(retries).toHaveLength(1);

    broken = null;
    retries.pop()!();
    await usage.backfilling;
    expect(usage.errors).toEqual({});
    expect(retries).toHaveLength(0);
    expect(asked.some(calendar)).toBe(true);
  });

  it("reads every visitor day after a restart when only that part failed", async () => {
    broken = calendar;
    const first = start<History>();
    first.readHistory();
    await first.backfilling;
    const wanted = from(asked.find(calendar)!);

    asked = [];
    broken = null;
    const second = start<History>();
    second.readHistory();
    await second.backfilling;
    expect(asked.filter(calendar).map(from)).toEqual([wanted]);

    asked = [];
    const third = start<History>();
    third.readHistory();
    await third.backfilling;
    expect(asked).toEqual([]);
  });
});

describe("the beat", () => {
  it("keeps the live numbers coming while one read is slow", async () => {
    let shown = 0;
    const usage = start<Record<string, unknown> & { tick(): void }>(() => {
      shown++;
    });
    const reads: Record<string, number> = {};
    const stub = (name: string, answer = Promise.resolve()) => {
      usage[name] = () => {
        reads[name] = (reads[name] ?? 0) + 1;
        return answer;
      };
    };
    for (const name of ["readRecent", "readMcp", "readLate", "readVideos"])
      stub(name);
    for (const name of ["readStripe", "readStars", "readSaved", "top"])
      stub(name);
    stub("readLongPresets", new Promise<void>(() => {}));

    for (let beat = 0; beat < 3; beat++) {
      usage.timers = {};
      usage.tick();
      await Bun.sleep(0);
    }
    expect(reads).toMatchObject({
      readRecent: 3,
      readMcp: 3,
      readLongPresets: 1,
    });
    expect(shown).toBe(2);
  });

  it("reads the live numbers while the history is tried again, not the wide ones", async () => {
    const usage = start<Record<string, unknown> & { tick(): void }>();
    const reads: string[] = [];
    for (const name of [
      "readRecent",
      "readMcp",
      "readLate",
      "readVideos",
      "readStripe",
      "readStars",
      "readSaved",
      "readLongPresets",
      "top",
    ])
      usage[name] = async () => void reads.push(name);

    usage.backfilling = new Promise<void>(() => {});
    usage.tick();
    await Bun.sleep(0);
    expect(reads).toContain("readMcp");
    expect(reads).not.toContain("readRecent");
    // Nothing was read, so nothing may say it was.
    expect(usage.readAt).not.toHaveProperty("posthog");

    usage.historyTried = true;
    usage.timers = {};
    usage.tick();
    await Bun.sleep(0);
    expect(reads).toContain("readRecent");
    for (const wide of ["readLate", "readLongPresets", "top"])
      expect(reads).not.toContain(wide);
  });
});
