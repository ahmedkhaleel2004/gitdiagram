// @vitest-environment node
// The video budget, locks and gallery index run as Lua scripts in Redis; the
// unit tests only mock them. These run the real scripts against a real Redis
// (see test-redis.ts). One file, so its tests never race each other's keys.
import { setTimeout as delay } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { TestRedis } from "./test-redis";

const redis = vi.hoisted(() => ({ current: null as TestRedis | null }));

vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/upstash", () => ({
  upstashCommand: (command: unknown[]) => redis.current!.command(command),
  upstashEval: (params: {
    script: string;
    keys?: string[];
    args?: Array<string | number>;
  }) => redis.current!.eval(params),
}));
vi.mock("~/server/admin/live-events", () => ({
  emitLiveEvent: async () => undefined,
}));
vi.mock("~/server/admin/controls", () => {
  const controls = async () => ({
    videoDailyLimit: null,
    videoPersonDailyLimit: null,
    videoPriorityPersonDailyLimit: null,
    videoNetworkDailyLimit: null,
  });
  return { readAdmissionControls: controls, readControls: controls };
});

import { readHashSnapshot } from "~/server/storage/hash-snapshot";
import type { VideoArtifact } from "~/features/explainer/types";
import {
  isVideoLockHeld,
  renderLockName,
  reserveVideoSlot,
  resetUsageToday,
  takeGateLookup,
  takePremiumVideo,
  takeVideoAttempt,
  tryPaidVideoRun,
  tryVideoLock,
  videoLimitReached,
} from "./limits";
import { admitRenderAhead } from "./render-ahead";
import {
  openRun,
  readVideoHealth,
  reapOrphanedRuns,
  rendersRunning,
} from "./run-journal";
import { startTestRedis } from "./test-redis";
import {
  claimVideoIndexBuild,
  fillVideoIndex,
  indexVideo,
  readVideoIndex,
  videoCard,
} from "./video-index";

const originalEnv = { ...process.env };

beforeAll(async () => {
  redis.current = await startTestRedis();
}, 15_000);

afterEach(async () => {
  process.env = { ...originalEnv };
  await redis.current!.clear("video:v1:*");
});

afterAll(async () => {
  await redis.current?.clear("video:v1:*");
  await redis.current?.stop();
});

const person = (
  visitorId: string,
  clientIp: string | null = "203.0.113.9",
) => ({
  visitorId,
  clientIp,
});

function setLimits(limits: Record<string, number>) {
  for (const [name, value] of Object.entries(limits))
    process.env[name] = String(value);
}

describe("the daily video budget (Redis)", () => {
  it("counts everyone, each person and each connection, and refunds", async () => {
    setLimits({
      VIDEO_DAILY_LIMIT: 3,
      VIDEO_PERSON_DAILY_LIMIT: 1,
      VIDEO_NETWORK_DAILY_LIMIT: 2,
    });
    const alice = await reserveVideoSlot(person("alice"), { priority: false });
    expect(alice.ok).toBe(true);
    expect(
      await reserveVideoSlot(person("alice"), { priority: false }),
    ).toEqual({ ok: false, reason: "person", limit: 1 });
    expect(
      (await reserveVideoSlot(person("bob"), { priority: false })).ok,
    ).toBe(true);
    // Two from this connection already.
    expect(
      await reserveVideoSlot(person("carol"), { priority: false }),
    ).toEqual({ ok: false, reason: "network", limit: 2 });
    expect(
      (
        await reserveVideoSlot(person("carol", "198.51.100.1"), {
          priority: false,
        })
      ).ok,
    ).toBe(true);
    // Three made today: nobody else may start one.
    expect(
      await reserveVideoSlot(person("dave", "192.0.2.1"), { priority: false }),
    ).toEqual({ ok: false, reason: "daily", limit: 3 });
    expect(
      await videoLimitReached(person("dave", "192.0.2.1"), { priority: false }),
    ).toEqual({ reason: "daily", limit: 3 });

    // A refund gives every counter back.
    if (!alice.ok) throw new Error("expected a slot");
    await alice.refund();
    expect(
      await videoLimitReached(person("alice"), { priority: false }),
    ).toBeNull();
    expect(
      (await reserveVideoSlot(person("alice"), { priority: false })).ok,
    ).toBe(true);
  });

  it("blocks everyone when a limit is 0", async () => {
    setLimits({ VIDEO_DAILY_LIMIT: 0 });
    expect(
      await reserveVideoSlot(person("alice"), { priority: false }),
    ).toEqual({ ok: false, reason: "daily", limit: 0 });
    expect(
      await videoLimitReached(person("alice"), { priority: false }),
    ).toEqual({ reason: "daily", limit: 0 });
  });

  it("gives someone in a priority place their higher limit", async () => {
    setLimits({
      VIDEO_PERSON_DAILY_LIMIT: 1,
      VIDEO_PRIORITY_PERSON_DAILY_LIMIT: 2,
    });
    for (let index = 0; index < 2; index++)
      expect(
        (await reserveVideoSlot(person("alice"), { priority: true })).ok,
      ).toBe(true);
    expect(await reserveVideoSlot(person("alice"), { priority: true })).toEqual(
      { ok: false, reason: "person", limit: 2 },
    );
  });

  it("starts over in a new epoch, where an old refund frees nothing", async () => {
    setLimits({ VIDEO_PERSON_DAILY_LIMIT: 1 });
    const before = await reserveVideoSlot(person("alice"), { priority: false });
    if (!before.ok) throw new Error("expected a slot");
    await expect(resetUsageToday("generate")).resolves.toBe(1);

    const after = await reserveVideoSlot(person("alice"), { priority: false });
    expect(after.ok).toBe(true);
    await before.refund();
    // The refund landed in the old epoch: alice's new video still counts.
    expect(
      await reserveVideoSlot(person("alice"), { priority: false }),
    ).toEqual({ ok: false, reason: "person", limit: 1 });
  });
});

describe("premium videos (Redis)", () => {
  it("counts per person and per connection, all or nothing, and refunds both", async () => {
    setLimits({
      VIDEO_PREMIUM_PERSON_DAILY_LIMIT: 1,
      VIDEO_PREMIUM_NETWORK_DAILY_LIMIT: 2,
    });
    const alice = await takePremiumVideo(person("alice"));
    expect(alice).not.toBeNull();
    expect(await takePremiumVideo(person("alice"))).toBeNull();
    // A fresh visitor id on the same connection gets one more, then none.
    expect(await takePremiumVideo(person("fresh-1"))).not.toBeNull();
    expect(await takePremiumVideo(person("fresh-2"))).toBeNull();
    // A refused take counted nothing: fresh-2 still has theirs elsewhere.
    expect(
      await takePremiumVideo(person("fresh-2", "198.51.100.1")),
    ).not.toBeNull();

    await alice!.refund();
    expect(await takePremiumVideo(person("fresh-3"))).not.toBeNull();
  });
});

describe("paid runs at once (Redis)", () => {
  it("caps the public, never the operator, and frees places on release or expiry", async () => {
    setLimits({ VIDEO_MAX_PAID_RUNS: 2 });
    const first = await tryPaidVideoRun({ operator: false, ttlMs: 60_000 });
    const second = await tryPaidVideoRun({ operator: false, ttlMs: 60_000 });
    expect(first && second).toBeTruthy();
    expect(
      await tryPaidVideoRun({ operator: false, ttlMs: 60_000 }),
    ).toBeNull();
    const operator = await tryPaidVideoRun({ operator: true, ttlMs: 60_000 });
    expect(operator).not.toBeNull();

    await first!();
    await operator!();
    expect(
      await tryPaidVideoRun({ operator: false, ttlMs: 50 }),
    ).not.toBeNull();
    expect(
      await tryPaidVideoRun({ operator: false, ttlMs: 60_000 }),
    ).toBeNull();
    // A run that died without releasing loses its place when it expires.
    await delay(80);
    expect(
      await tryPaidVideoRun({ operator: false, ttlMs: 60_000 }),
    ).not.toBeNull();
  });
});

describe("the per-repository lock (Redis)", () => {
  it("has one holder, and a holder whose lock expired cannot free the next one's", async () => {
    const release = await tryVideoLock("generate:a/b", 50);
    expect(release).not.toBeNull();
    expect(await tryVideoLock("generate:a/b", 50)).toBeNull();
    expect(await isVideoLockHeld("generate:a/b")).toBe(true);

    await delay(80);
    const next = await tryVideoLock("generate:a/b", 60_000);
    expect(next).not.toBeNull();
    await release!();
    expect(await isVideoLockHeld("generate:a/b")).toBe(true);
    await next!();
    expect(await isVideoLockHeld("generate:a/b")).toBe(false);
    expect(await tryVideoLock("generate:a/b", 60_000)).not.toBeNull();
  });
});

describe("a lock held as a lease (Redis)", () => {
  it("is renewed while its holder lives, free soon after it dies, and given up at its longest hold", async () => {
    const { tryLeasedLock } = await import("~/server/storage/distributed-lock");
    const key = "video:v1:lock:lease-test";
    const releaseFailureEvent = "test.release_failed";
    const held = () => redis.current!.command<number>(["EXISTS", key]);
    // Never let go by its holder. Taken before the spy, so it keeps renewing.
    const maxKey = "video:v1:lock:lease-max";
    const maxHeld = () => redis.current!.command<number>(["EXISTS", maxKey]);
    const releaseMax = await tryLeasedLock({
      key: maxKey,
      leaseMs: 1_200,
      maxMs: 2_000,
      releaseFailureEvent,
    });
    // The holder's renewals, so the test can stop them as a kill would.
    const timers: Array<ReturnType<typeof setInterval>> = [];
    const realSetInterval = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
      ...args: Parameters<typeof setInterval>
    ) => {
      const timer = realSetInterval(...args);
      timers.push(timer);
      return timer;
    }) as typeof setInterval);
    try {
      const release = await tryLeasedLock({
        key,
        leaseMs: 1_500,
        maxMs: 60_000,
        releaseFailureEvent,
      });
      expect(release).not.toBeNull();
      expect(
        await tryLeasedLock({
          key,
          leaseMs: 1_500,
          maxMs: 60_000,
          releaseFailureEvent,
        }),
      ).toBeNull();
      // Past its first lease: still held, because it was renewed.
      await delay(1_500);
      expect(await held()).toBe(1);
      expect(await maxHeld()).toBe(1);
      // Past the longest hold of one; the other is past its lease and renewed.
      await delay(1_200);
      expect(await maxHeld()).toBe(0);
      await releaseMax!();
      expect(await held()).toBe(1);
      // The holder dies: nothing renews, nothing releases.
      for (const timer of timers) clearInterval(timer);
      await delay(1_800);
      expect(await held()).toBe(0);
      // The dead holder's release, were it ever to run, frees nobody else's.
      const next = await tryLeasedLock({
        key,
        leaseMs: 1_500,
        maxMs: 60_000,
        releaseFailureEvent,
      });
      await release!();
      expect(await held()).toBe(1);
      await next!();
      expect(await held()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  }, 15_000);
});

describe("the run journal (Redis)", () => {
  const counter = (key: string) =>
    redis.current!.command<string | null>(["GET", key]);

  it("keeps score of runs that end, and leaves their budget alone", async () => {
    const slot = await reserveVideoSlot(person("dana"), { priority: false });
    if (!slot.ok) throw new Error("no slot");
    const done = openRun({
      kind: "generate",
      repository: "a/b",
      refund: slot.keys,
    });
    await done.close("complete");
    const failed = openRun({
      kind: "render",
      repository: "a/b",
      format: "vertical",
    });
    await failed.close("error", "Segment 0-150 failed (render)");
    // Closing twice counts once.
    await failed.close("error");
    const failures = await redis.current!.command<string[]>([
      "LRANGE",
      "video:v1:failures",
      0,
      -1,
    ]);
    expect(failures.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        kind: "render",
        repository: "a/b",
        format: "vertical",
        outcome: "error",
        error: "Segment 0-150 failed (render)",
      }),
    ]);
    expect(await readVideoHealth(1)).toEqual({
      generate: { started: 1, complete: 1, error: 0, lost: 0, stopped: 0 },
      render: { started: 1, complete: 0, error: 1, lost: 0, stopped: 0 },
    });
    expect(await reapOrphanedRuns(Date.now() + 3_600_000)).toBe(0);
    expect(await counter(slot.keys[0]!)).toBe("1");
  });

  it("gives back what a run that died had reserved, once, and counts it lost", async () => {
    setLimits({ VIDEO_PREMIUM_PERSON_DAILY_LIMIT: 1 });
    const slot = await reserveVideoSlot(person("erin"), { priority: false });
    const premium = await takePremiumVideo(person("erin"));
    if (!slot.ok || !premium) throw new Error("no slot");
    const run = openRun({
      kind: "generate",
      repository: "a/b",
      refund: slot.keys,
    });
    run.alsoRefund(premium.keys);
    // Give the journal's writes a moment; the run then never ends.
    await delay(200);
    // A run that still beats is not an orphan.
    expect(await reapOrphanedRuns()).toBe(0);
    expect(await counter(slot.keys[0]!)).toBe("1");

    const [id] = await redis.current!.command<string[]>([
      "ZRANGE",
      "video:v1:runs",
      0,
      -1,
    ]);
    const later = Date.now() + 41_000;
    const [first, second] = await Promise.all([
      reapOrphanedRuns(later),
      reapOrphanedRuns(later),
    ]);
    expect(first + second).toBe(1);
    for (const key of [...slot.keys, ...premium.keys])
      expect(await counter(key)).toBe("0");
    expect((await readVideoHealth(1)).generate).toEqual({
      started: 1,
      complete: 0,
      error: 0,
      lost: 1,
      stopped: 0,
    });
    // Were the run alive after all, its next beat puts its entry back; its
    // ending is still not counted a second time.
    await redis.current!.command(["ZADD", "video:v1:runs", Date.now(), id!]);
    await run.close("complete");
    expect((await readVideoHealth(1)).generate.complete).toBe(0);
    expect(await redis.current!.command(["ZCARD", "video:v1:runs"])).toBe(0);
  });
});

describe("per-connection windows (Redis)", () => {
  it("allows so many attempts per window and gives none back", async () => {
    setLimits({ VIDEO_NETWORK_ATTEMPT_LIMIT: 2 });
    expect((await takeVideoAttempt("203.0.113.9")).ok).toBe(true);
    expect((await takeVideoAttempt("203.0.113.9")).ok).toBe(true);
    const third = await takeVideoAttempt("203.0.113.9");
    expect(third.ok).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
    // Each connection has its own count, and the counter expires.
    expect((await takeVideoAttempt("198.51.100.1")).ok).toBe(true);
    const [key] = await redis.current!.command<string[]>([
      "KEYS",
      "video:v1:attempts:203.0.113.9:*",
    ]);
    const ttl = await redis.current!.command<number>(["TTL", key]);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(3600);
  });

  it("allows five feed lookups per connection", async () => {
    const results = [];
    for (let index = 0; index < 7; index++)
      results.push(await takeGateLookup("2001:db8::1"));
    expect(results).toEqual([true, true, true, true, true, false, false]);
    // The rest of the same /64 is the same connection.
    expect(await takeGateLookup("2001:db8::ffff")).toBe(false);
  });
});

describe("the gallery index (Redis)", () => {
  const artifact = (repo: string, createdAt: string) =>
    ({
      createdAt,
      repository: `acme/${repo}`,
      meta: { owner: "Acme", repo, stars: 1, language: "Go" },
      plan: { title: repo, beats: [{ narration: "Hi." }] },
      timing: { DURATION: 60 },
    }) as unknown as VideoArtifact;

  it("keeps the newest card, and marks the index ready only after a complete build", async () => {
    const older = artifact("widget", "2026-09-01T00:00:00.000Z");
    const newer = artifact("widget", "2026-09-02T00:00:00.000Z");
    await indexVideo(newer, { posterAt: 7 });
    // A late write for the version it replaced never wins.
    await indexVideo(older);
    expect(await readVideoIndex()).toEqual({
      ready: false,
      cards: [videoCard(newer, 7)],
    });

    // A build never overwrites a card written meanwhile.
    const other = videoCard(artifact("other", "2026-08-01T00:00:00.000Z"));
    await fillVideoIndex([videoCard(older), other], { complete: false });
    let index = await readVideoIndex();
    expect(index.ready).toBe(false);
    expect(index.cards).toHaveLength(2);
    expect(index.cards).toContainEqual(videoCard(newer, 7));

    await fillVideoIndex([other], { complete: true });
    index = await readVideoIndex();
    expect(index.ready).toBe(true);
    expect(index.cards).toHaveLength(2);
  });

  it("refreshes only edited cards, including a replacement poster", async () => {
    const command = vi.fn(redis.current!.command);
    const key = "video:v1:index";
    const video = artifact("widget", "2026-09-01T00:00:00.000Z");
    await indexVideo(video);
    const first = await readHashSnapshot(redis.current!.command, key);
    await indexVideo(video, { posterAt: 7 });
    await indexVideo(video, { posterAt: 8 });
    const next = await readHashSnapshot(redis.current!.command, key, first);
    expect(JSON.parse(next.rows["acme/widget"]!)).toEqual(videoCard(video, 8));
    expect(next.revision).toBe(first.revision + 2);
    expect(await redis.current!.command(["ZCARD", key + ":changes"])).toBe(1);
    expect(
      await readHashSnapshot(
        <T>(args: unknown[]) => command(args) as Promise<T>,
        key,
        next,
      ),
    ).toBe(next);
    expect(command.mock.calls).toEqual([[["GET", key + ":revision"]]]);
  });

  it("lets one caller build at a time", async () => {
    expect(await claimVideoIndexBuild()).toBe(true);
    expect(await claimVideoIndexBuild()).toBe(false);
    const ttl = await redis.current!.command<number>([
      "TTL",
      "video:v1:index:building",
    ]);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);
  });
});

describe("an MP4 made before anyone asks for it", () => {
  const film = (name: string) =>
    ({
      repository: `acme/${name}`,
      createdAt: "2026-09-24T08:06:45.297Z",
    }) as VideoArtifact;
  const admit = async (name: string) => {
    const admission = await admitRenderAhead(film(name));
    return admission.ok ? admission : admission.reason;
  };

  it("starts one at a time, and holds the film's lock as a press would", async () => {
    const first = await admitRenderAhead(film("one"));
    expect(await admit("two")).toBe("another ahead");
    expect(
      await isVideoLockHeld(renderLockName(film("one"), "landscape")),
    ).toBe(true);
    if (first.ok) await first.release();
    expect(await admit("two")).toMatchObject({ ok: true });
  });

  it("is skipped while a visitor's MP4 is being made, leaving no lock behind", async () => {
    const video = openRun({ kind: "generate", repository: "acme/other" });
    const visitor = openRun({ kind: "render", repository: "acme/asked" });
    await vi.waitFor(async () => expect(await rendersRunning()).toBe(1));
    expect(await admit("one")).toBe("busy");
    expect(
      await isVideoLockHeld(renderLockName(film("one"), "landscape")),
    ).toBe(false);
    await visitor.close("complete");
    expect(await admit("one")).toMatchObject({ ok: true });
    await video.close("complete");
  });

  it("is skipped when someone has pressed for the same film", async () => {
    await tryVideoLock(renderLockName(film("one"), "landscape"), 60_000);
    expect(await admit("one")).toBe("taken");
    expect(await admit("two")).toMatchObject({ ok: true });
  });

  it("frees the film within seconds of its container dying, for the next press", async () => {
    const admission = await admitRenderAhead(film("one"));
    const key = `video:v1:lock:${renderLockName(film("one"), "landscape")}`;
    const left = await redis.current!.command<number>(["PTTL", key]);
    expect(left).toBeGreaterThan(5_000);
    expect(left).toBeLessThanOrEqual(10_000);
    if (admission.ok) await admission.release();
  });

  it("stops at the daily cap", async () => {
    process.env.VIDEO_RENDER_AHEAD_DAILY_LIMIT = "1";
    const first = await admitRenderAhead(film("one"));
    if (first.ok) await first.release();
    expect(await admit("two")).toBe("daily cap");
    // 0 turns it off.
    process.env.VIDEO_RENDER_AHEAD_DAILY_LIMIT = "0";
    expect(await admit("three")).toBe("daily cap");
  });
});
