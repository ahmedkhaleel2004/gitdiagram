import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { fingerprints as current, sources } from "../scripts/fingerprints";
import { invoke, type Command } from "./commands";
import { fingerprints } from "./scripts-fingerprints";
import { fixture } from "./scripts-fixture";

const lua = sources();

test("the allowlist matches the app and dashboard Lua exactly", () => {
  expect(current()).toEqual(fingerprints);
});

test("an unrecognized script cannot touch storage", () => {
  const { store, call } = fixture();
  const known = lua.get("storage/distributed-lock.RELEASE_LOCK_SCRIPT")!;
  call("SET", "lock", "owner");
  expect(() =>
    invoke(store, ["EVAL", known + "\nreturn 0", 1, "lock", "owner"]),
  ).toThrow("Unknown EVAL script");
  expect(call("GET", "lock")).toBe("owner");
});

// Run with REDIS_TEST_URL to replay the same calls against actual Redis Lua.
// The fixed expected responses keep the same coverage in a worker-only checkout.
test("all production scripts match Redis through the EVAL wire format", async () => {
  const { store, db, call } = fixture();
  const run = db.transaction((cmd: Command) => invoke(store, cmd));
  const redis = process.env.REDIS_TEST_URL
    ? new RedisClient(process.env.REDIS_TEST_URL)
    : null;
  const touched = new Set<string>();
  const covered = new Set<string>();
  const prefix = "test:state:" + crypto.randomUUID() + ":";
  function scenario(name: keyof typeof fingerprints, ...keys: string[]) {
    const source = lua.get(name)!;
    const ids = keys.map((key) => prefix + key);
    return async (expected: unknown, ...args: (string | number)[]) => {
      covered.add(name);
      for (const id of ids) touched.add(id);
      const command: Command = ["EVAL", source, ids.length, ...ids, ...args];
      expect(run(command), name).toEqual(expected);
      if (redis)
        expect(
          await redis.send("EVAL", command.slice(1).map(String)),
          name,
        ).toEqual(expected);
    };
  }

  try {
    const controls = scenario(
      "admin/controls.WRITE_CONTROLS_SCRIPT",
      "controls",
    );
    await controls(1, 4, "mode", "off", "limit", "10");
    await controls(1, 2, "mode", "on", "limit");
    expect(call("HGETALL", prefix + "controls")).toEqual(["mode", "on"]);
    const park = scenario("admin/live-events.PARK_SCRIPT", "watch", "events");
    await park(0, "older", 1, 60000);
    await park(0, "newer", 1, 60000);
    await scenario(
      "admin/live-events.DRAIN_SCRIPT",
      "watch",
      "events",
    )(["newer"], 60000);
    await park(1, "live", 1, 60000);
    const signIn = scenario(
      "admin/sign-in-guard.SIGN_IN_SCRIPT",
      "attempts",
      "notice",
    );
    await signIn([0, 0, 1], 2, 60, 90, 1);
    await signIn([0, 0, 0], 2, 60, 90, 1);
    await signIn([1, 60, 0], 2, 60, 90, 0);
    await signIn([1, 60, 0], 2, 60, 90, 1);

    const claim = scenario(
      "diagram-layout/request.CLAIM_SCRIPT",
      "request",
      "jobs",
    );
    await claim(1, 60, 1);
    await claim(0, 60, 1);
    await scenario("diagram-layout/request.CLAIM_SCRIPT", "request2", "jobs")(
      -1,
      60,
      1,
    );

    const reserve = scenario(
      "explainer/limits.RESERVE_SCRIPT",
      "daily",
      "user",
      "network",
      "epoch",
    );
    await reserve(-1, 2, 1, 1, 60, 1);
    await reserve(0, 2, 1, 1, 60, 0);
    await reserve(2, 2, 1, 1, 60, 0);
    await scenario(
      "explainer/limits.REFUND_SCRIPT",
      "daily",
      "user",
      "network",
    )(0);
    await reserve(0, 2, 1, 1, 60, 0);
    const premium = scenario(
      "explainer/limits.TAKE_PREMIUM_SCRIPT",
      "premium",
      "premiumNet",
    );
    await premium(1, 5, 1, 60);
    await premium(0, 5, 1, 60);
    const paid = scenario("explainer/limits.PAID_RUN_SCRIPT", "paid");
    await paid(1, 1, 1, 0, 10, "run", 60000);
    await paid(0, 2, 1, 0, 20, "new", 60000);
    await paid(1, 10, 1, 0, 20, "new", 60000);
    await paid(1, 11, 1, 1, 30, "forced", 60000);
    const limit = scenario("explainer/limits.WINDOW_SCRIPT", "window");
    await limit(1, 1, 60);
    await limit(0, 1, 60);

    const reclaim = scenario(
      "explainer/payments.RECLAIM",
      "payment",
      "complete",
    );
    const refund = scenario("explainer/payments.TAKE_FOR_REFUND", "payment");
    await reclaim(0, "running:1", 1, 60);
    await refund(1, "running:1", 1, 60);
    await reclaim(0, "running:2", 1, 60);
    await reclaim(1, "running:2", 2, 60);
    await refund(0, "refunding", 2, 60);
    await refund(1, "refunding", 3, 60);
    await refund(0, "refunding", 4, 60);
    await scenario("explainer/run-journal.1", "totals")(1, "success", 60);
    await scenario("explainer/run-journal.2", "entries")(1, "entry", 1, 60);

    const video = scenario(
      "explainer/video-index.WRITE_SCRIPT",
      "videos",
      "revision",
      "changes",
    );
    await video(1, "missing", "id", '{"createdAt":"2"}', "2");
    await video(0, "missing", "id", "{}", "3");
    await video(0, "replace", "id", "{}", "1");
    await video(1, "replace", "id", '{"createdAt":"3"}', "3");
    expect(call("GET", prefix + "revision")).toEqual("2");

    const cancel = scenario(
      "generate/cancellation.MARK_CANCELLED_SCRIPT",
      "active",
      "pending",
    );
    const register = scenario(
      "generate/cancellation.REGISTER_ACTIVE_SCRIPT",
      "active",
      "pending",
    );
    const release = scenario(
      "generate/cancellation.UNREGISTER_ACTIVE_SCRIPT",
      "active",
      "pending",
    );
    await cancel(0, "owner", 60, 30);
    await register(1, "owner", 60, 30);
    expect(call("GET", prefix + "pending")).toBe("1");
    await register(0, "other", 60, 30);
    await cancel(1, "owner", 60, 30);
    await release(0, "other");
    await release(1, "owner");
    const rate = scenario(
      "generate/rate-limit.GENERATION_RATE_LIMIT_SCRIPT",
      "rate",
    );
    await rate([1, 60], 1, 60);
    await rate([0, 60], 1, 60);
    await scenario(
      "generate/rate-limit.GENERATION_RATE_LIMIT_REFUND_SCRIPT",
      "rate",
    )(1);
    const person = scenario(
      "github-connect/people.RECORD_SCRIPT",
      "people",
      "revisionP",
      "changesP",
    );
    await person(1, "id", '{"login":"one"}', 1000);
    await person(2, "id", '{"login":"two"}', 2000);
    expect(JSON.parse(String(call("HGET", prefix + "people", "id")))).toEqual({
      login: "two",
      first: 1000,
      last: 2000,
      n: 2,
    });

    const record = scenario("mcp/usage.RECORD_SCRIPT", "day", "feed");
    await record(1, 60, "client:test");
    await record(0, 60, "client:test");
    await scenario(
      "mcp/usage.HGETALL_SCRIPT",
      "day",
      "missing",
    )([["client:test", "2"], []]);
    await scenario("workers/admin/src/usage.1", "day")([["client:test", "2"]]);
    await scenario("mcp/usage.RECORD_SCRIPT", "day")(
      0,
      60,
      ...Array.from({ length: 201 }, (_, i) => "client:" + i),
    );
    expect(call("HGET", prefix + "day", "client:other")).toBe("2");

    const click = scenario(
      "sponsor-clicks.CLAIM_SCRIPT",
      "view",
      "campaign",
      "net",
    );
    await click(1, 60, 1, 60, 1);
    await click(0, 60, 1, 60, 1);
    const overflow = scenario(
      "sponsor-clicks.CLAIM_SCRIPT",
      "view2",
      "campaign",
    );
    await overflow(-1, 60, 1, 60);
    await overflow(-2, 60, 1, 60);

    const enqueue = scenario(
      "storage/browse-index-pending.UPSERT_PENDING_BROWSE_ENTRY_SCRIPT",
      "pendingBrowse",
    );
    const ack = scenario(
      "storage/browse-index-pending.ACKNOWLEDGE_PENDING_BROWSE_ENTRIES_SCRIPT",
      "pendingBrowse",
    );
    await enqueue(1, "repo", "2", "2|row");
    await enqueue(0, "repo", "1", "1|row");
    await ack(0, "repo", "1|row");
    await ack(1, "repo", "2|row");
    await register(1, "owner", 60, 30);
    await scenario("storage/distributed-lock.RENEW_LOCK_SCRIPT", "active")(
      1,
      "owner",
      60000,
    );
    const unlock = scenario(
      "storage/distributed-lock.RELEASE_LOCK_SCRIPT",
      "active",
    );
    await unlock(0, "stranger");
    await unlock(1, "owner");

    const check = scenario(
      "storage/quota-store.QUOTA_CHECK_SCRIPT",
      "quota",
      "leases",
    );
    const start = scenario(
      "storage/quota-store.QUOTA_MARK_STARTED_SCRIPT",
      "quota",
    );
    const finalize = scenario(
      "storage/quota-store.QUOTA_FINALIZE_SCRIPT",
      "quota",
      "leases",
    );
    await check([1, 0], 100, 70, 60, "a", 0, 10);
    await check([1, 0], 100, 70, 60, "a", 1, 10);
    await check([1, 0], 100, 30, 60, "b", 1, 10);
    await start(1, "a", 60);
    await check([0, 0], 100, 1, 60, "c", 10, 10);
    await check([0, 70], 100, 40, 60, "c", 11, 10);
    await check([1, 70], 100, 30, 60, "c", 11, 10);
    await start(0, "b", 60);
    await finalize(20, 20, 60, "a");
    await finalize(20, 90, 60, "a");
    await finalize(20, 90, 60, "unknown");
    await finalize(25, 5, 60, "b");
    await finalize(45, 20, 60, "c");
    expect(call("HGET", prefix + "quota", "reserved_tokens")).toBeNull();
    expect([...covered].sort()).toEqual(Object.keys(fingerprints).sort());

    if (redis) {
      // Compare persisted state too. Hash iteration order and JSON field
      // order are unspecified, so compare each field by name.
      for (const key of touched) {
        const kind = call("TYPE", key);
        expect(await redis.send("TYPE", [key]), key).toBe(kind);
        const ttl = Number(call("TTL", key));
        const actual = Number(await redis.send("TTL", [key]));
        if (ttl < 0) expect(actual, key).toBe(ttl);
        else expect(Math.abs(actual - ttl), key).toBeLessThanOrEqual(1);
        if (kind === "hash") {
          const fields = call("HGETALL", key) as string[];
          expect(await redis.send("HLEN", [key]), key).toBe(fields.length / 2);
          const values: string[] = await redis.send("HMGET", [
            key,
            ...fields.filter((_, i) => i % 2 === 0),
          ]);
          const expected = fields.filter((_, i) => i % 2 === 1);
          if (key === prefix + "people")
            expect(values.map((s) => JSON.parse(s))).toEqual(
              expected.map((s) => JSON.parse(s)),
            );
          else expect(values, key).toEqual(expected);
        } else if (kind === "string") {
          expect(await redis.send("GET", [key]), key).toEqual(call("GET", key));
        } else if (kind === "zset" || kind === "list") {
          const cmd = kind === "zset" ? "ZRANGE" : "LRANGE";
          expect(await redis.send(cmd, [key, "0", "-1"]), key).toEqual(
            call(cmd, key, 0, -1),
          );
        }
      }
    }
  } finally {
    if (redis) {
      try {
        if (touched.size) await redis.send("DEL", [...touched]);
      } finally {
        redis.close();
      }
    }
  }
});
