import { createHash } from "node:crypto";
import { fingerprints } from "./scripts-fingerprints";

// EVAL is only a wire format. Look up the exact Lua source and run a fixed,
// synchronous handler inside the store's transaction. Never interpret Lua.
type Call = (command: string, ...args: (string | number)[]) => unknown;
type Handler = (call: Call, keys: string[], args: string[]) => unknown;
type Inputs<N extends number, T extends string[] = []> = T["length"] extends N
  ? [...T, ...string[]]
  : Inputs<N, [...T, string]>;

function script<K extends number, A extends number>(
  keys: K,
  args: A,
  run: (call: Call, keys: Inputs<K>, args: Inputs<A>) => unknown,
): Handler {
  return (call, k, a) => {
    if (k.length < keys || a.length < args)
      throw new Error("Missing EVAL parameters");
    return run(call, k as Inputs<K>, a as Inputs<A>);
  };
}

function windowCount(call: Call, key: string, ttl: string) {
  const count = Number(call("INCR", key));
  if (count === 1 || Number(call("TTL", key)) < 0) call("EXPIRE", key, ttl);
  return count;
}

function takeBudget(call: Call, keys: string[], limits: string[]) {
  const ttl = limits[keys.length];
  if (ttl === undefined) throw new Error("Missing budget TTL");
  const blocked = keys.findIndex(
    (key, i) => Number(call("GET", key)) >= Number(limits[i]),
  );
  if (blocked >= 0) return blocked + 1;
  for (const key of keys) {
    call("INCR", key);
    call("EXPIRE", key, ttl);
  }
  return 0;
}

function staleClaim(value: unknown, before: string) {
  const time = /^running:(\d+)$/.exec(String(value))?.[1];
  return time !== undefined && Number(time) < Number(before);
}

function writeRevision(
  call: Call,
  [hash, revision, changes]: Inputs<3>,
  id: string,
  row: string,
) {
  call("HSET", hash, id, row);
  call("ZADD", changes, Number(call("INCR", revision)), id);
}

function setReserved(call: Call, key: string, reserved: number) {
  if (reserved <= 0) call("HDEL", key, "reserved_tokens");
  else call("HSET", key, "reserved_tokens", reserved);
}

const readDays: Handler = (call, keys) =>
  keys.map((key) => call("HGETALL", key));

const handlers: Record<keyof typeof fingerprints, Handler> = {
  "admin/controls.WRITE_CONTROLS_SCRIPT": script(
    1,
    1,
    (call, [key], [count, ...fields]) => {
      const split = Number(count);
      if (split > 0) call("HSET", key, ...fields.slice(0, split));
      if (fields.length > split) call("HDEL", key, ...fields.slice(split));
      return 1;
    },
  ),
  "admin/live-events.PARK_SCRIPT": script(
    2,
    3,
    (call, [watch, list], [event, limit, ttl]) => {
      if (call("EXISTS", watch)) return 1;
      call("RPUSH", list, event);
      call("LTRIM", list, -Number(limit), -1);
      call("PEXPIRE", list, ttl);
      return 0;
    },
  ),
  "admin/live-events.DRAIN_SCRIPT": script(
    2,
    1,
    (call, [watch, list], [ttl]) => {
      call("SET", watch, "1", "PX", ttl);
      const parked = call("LRANGE", list, 0, -1);
      call("DEL", list);
      return parked;
    },
  ),
  "admin/sign-in-guard.SIGN_IN_SCRIPT": script(
    2,
    4,
    (call, [key, notice], [limit, ttl, noticeTtl, record]) => {
      const count =
        record === "1" ? windowCount(call, key, ttl) : Number(call("GET", key));
      if (record === "1" ? count > Number(limit) : count >= Number(limit))
        return [1, call("TTL", key), 0];
      const announce =
        record === "1" && call("SET", notice, "1", "NX", "EX", noticeTtl);
      return [0, 0, announce ? 1 : 0];
    },
  ),
  "diagram-layout/request.CLAIM_SCRIPT": script(
    2,
    2,
    (call, [key, budget], [ttl, limit]) => {
      if (!call("SET", key, "1", "NX", "EX", ttl)) return 0;
      const count = Number(call("INCR", budget));
      if (count === 1) call("EXPIRE", budget, 120);
      if (count <= Number(limit)) return 1;
      call("DEL", key);
      return -1;
    },
  ),
  "explainer/limits.RESERVE_SCRIPT": script(4, 5, (call, keys, args) => {
    if ((call("GET", keys[3]) ?? "0") !== args[4]) return -1;
    return takeBudget(call, keys.slice(0, 3), args);
  }),
  "explainer/limits.REFUND_SCRIPT": (call, keys) => {
    for (const key of keys) if (Number(call("GET", key)) > 0) call("DECR", key);
    return 0;
  },
  "explainer/limits.TAKE_PREMIUM_SCRIPT": (call, keys, args) =>
    takeBudget(call, keys, args) === 0 ? 1 : 0,
  "explainer/limits.PAID_RUN_SCRIPT": script(
    1,
    6,
    (call, [key], [now, limit, force, deadline, id, ttl]) => {
      call("ZREMRANGEBYSCORE", key, "-inf", now);
      if (force !== "1" && Number(call("ZCARD", key)) >= Number(limit))
        return 0;
      call("ZADD", key, deadline, id);
      call("PEXPIRE", key, ttl);
      return 1;
    },
  ),
  "explainer/limits.WINDOW_SCRIPT": script(1, 2, (call, [key], [limit, ttl]) =>
    windowCount(call, key, ttl) > Number(limit) ? 0 : 1,
  ),
  "explainer/payments.RECLAIM": script(
    2,
    3,
    (call, [key, complete], [value, before, ttl]) => {
      if (!staleClaim(call("GET", key), before) || call("EXISTS", complete))
        return 0;
      call("SET", key, value, "EX", ttl);
      return 1;
    },
  ),
  "explainer/payments.TAKE_FOR_REFUND": script(
    1,
    3,
    (call, [key], [value, before, ttl]) => {
      const current = call("GET", key);
      if (current !== null && !staleClaim(current, before)) return 0;
      call("SET", key, value, "EX", ttl);
      return 1;
    },
  ),
  "explainer/run-journal.1": script(1, 2, (call, [key], [field, ttl]) => {
    call("HINCRBY", key, field, 1);
    call("EXPIRE", key, ttl);
    return 1;
  }),
  "explainer/run-journal.2": script(
    1,
    3,
    (call, [key], [entry, limit, ttl]) => {
      call("LPUSH", key, entry);
      call("LTRIM", key, 0, Number(limit) - 1);
      call("EXPIRE", key, ttl);
      return 1;
    },
  ),
  "explainer/video-index.WRITE_SCRIPT": script(
    3,
    1,
    (call, keys, [mode, ...entries]) => {
      if (entries.length % 3) throw new Error("Incomplete video index entry");
      let written = 0;
      for (let i = 0; i < entries.length; i += 3) {
        const id = entries[i]!;
        const current = call("HGET", keys[0], id) as string | null;
        if (current !== null) {
          if (mode !== "replace") continue;
          const stored = /"createdAt":"([^"]*)"/.exec(current)?.[1];
          if (stored && stored > entries[i + 2]!) continue;
        }
        writeRevision(call, keys, id, entries[i + 1]!);
        written++;
      }
      return written;
    },
  ),
  "generate/cancellation.MARK_CANCELLED_SCRIPT": script(
    2,
    3,
    (call, [key, pending], [id, ttl, pendingTtl]) => {
      const active = call("GET", key);
      if (active === id) {
        call("SET", pending, "1", "EX", ttl);
        return 1;
      }
      if (active === null) call("SET", pending, id, "EX", pendingTtl);
      return 0;
    },
  ),
  "generate/cancellation.REGISTER_ACTIVE_SCRIPT": script(
    2,
    3,
    (call, [key, pending], [id, ttl, cancelTtl]) => {
      if (!call("SET", key, id, "EX", ttl, "NX")) return 0;
      const value = call("GET", pending);
      if (value === id) call("SET", pending, "1", "EX", cancelTtl);
      else if (value !== null) call("DEL", pending);
      return 1;
    },
  ),
  "generate/cancellation.UNREGISTER_ACTIVE_SCRIPT": script(
    2,
    1,
    (call, [key, pending], [id]) => {
      if (call("GET", key) !== id) return 0;
      call("DEL", key, pending);
      return 1;
    },
  ),
  "generate/rate-limit.GENERATION_RATE_LIMIT_SCRIPT": script(
    1,
    2,
    (call, [key], [limit, seconds]) => {
      const count = windowCount(call, key, seconds);
      return [count > Number(limit) ? 0 : 1, call("TTL", key)];
    },
  ),
  "generate/rate-limit.GENERATION_RATE_LIMIT_REFUND_SCRIPT": script(
    1,
    0,
    (call, [key]) => {
      if (!(Number(call("GET", key)) > 0)) return 0;
      call("DECR", key);
      return 1;
    },
  ),
  "github-connect/people.RECORD_SCRIPT": script(
    3,
    3,
    (call, keys, [id, profile, now]) => {
      const old = call("HGET", keys[0], id);
      let previous: { first?: number; n?: number } | null = null;
      if (typeof old === "string") {
        try {
          previous = JSON.parse(old);
        } catch {
          /* The Lua pcall ignores corrupt profiles. */
        }
      }
      const n = (previous?.n ?? 0) + 1;
      const row = {
        ...JSON.parse(profile),
        first: Number(previous?.first ?? now),
        last: Number(now),
        n,
      };
      writeRevision(call, keys, id, JSON.stringify(row));
      return n;
    },
  ),
  "mcp/usage.RECORD_SCRIPT": script(
    1,
    1,
    (call, [key, notice], [ttl, ...fields]) => {
      for (let field of fields) {
        if (
          field.startsWith("client:") &&
          !call("HEXISTS", key, field) &&
          Number(call("HLEN", key)) >= 200
        )
          field = "client:other";
        call("HINCRBY", key, field, 1);
      }
      call("EXPIRE", key, ttl);
      return notice !== undefined && call("SET", notice, "1", "NX", "EX", 600)
        ? 1
        : 0;
    },
  ),
  "mcp/usage.HGETALL_SCRIPT": readDays,
  "workers/admin/src/usage.1": readDays,
  "sponsor-clicks.CLAIM_SCRIPT": script(
    2,
    3,
    (call, [key, campaign, ...networks], [ttl, ceiling, window, cap]) => {
      if (
        networks[0] !== undefined &&
        Number(call("GET", networks[0])) >= Number(cap)
      )
        return 0;
      if (Number(call("GET", campaign)) >= Number(ceiling)) {
        if (call("EXISTS", key)) return 0;
        return call("INCR", campaign) === Number(ceiling) + 1 ? -1 : -2;
      }
      if (!call("SET", key, "1", "NX", "EX", ttl)) return 0;
      for (const counter of [campaign, ...networks])
        if (call("INCR", counter) === 1) call("EXPIRE", counter, window);
      return 1;
    },
  ),
  "storage/browse-index-pending.UPSERT_PENDING_BROWSE_ENTRY_SCRIPT": script(
    1,
    3,
    (call, [key], [field, sort, value]) => {
      const old = call("HGET", key, field) as string | null;
      if (
        old !== null &&
        old.includes("|") &&
        old.slice(0, old.indexOf("|")) >= sort
      )
        return 0;
      call("HSET", key, field, value);
      return 1;
    },
  ),
  "storage/browse-index-pending.ACKNOWLEDGE_PENDING_BROWSE_ENTRIES_SCRIPT":
    script(1, 0, (call, [key], args) => {
      let removed = 0;
      for (let i = 0; i < args.length; i += 2) {
        const field = args[i]!;
        if (call("HGET", key, field) === args[i + 1])
          removed += Number(call("HDEL", key, field));
      }
      return removed;
    }),
  "storage/distributed-lock.RELEASE_LOCK_SCRIPT": script(
    1,
    1,
    (call, [key], [id]) => (call("GET", key) === id ? call("DEL", key) : 0),
  ),
  "storage/distributed-lock.RENEW_LOCK_SCRIPT": script(
    1,
    2,
    (call, [key], [id, ttl]) =>
      call("GET", key) === id ? call("PEXPIRE", key, ttl) : 0,
  ),
  "storage/quota-store.QUOTA_CHECK_SCRIPT": script(
    2,
    6,
    (call, [key, leases], [limit, requested, ttl, id, now, duration]) => {
      let used = Number(call("HGET", key, "used_tokens"));
      let reserved = Number(call("HGET", key, "reserved_tokens"));
      const expired = call("ZRANGEBYSCORE", leases, "-inf", now) as string[];
      let reclaimed = 0;
      for (const stale of expired) {
        const tokens = call("HGET", key, "reservation:" + stale);
        if (tokens === null) continue;
        reclaimed += Number(tokens);
        call("HDEL", key, "reservation:" + stale);
        // A started job may already have spent its full bound. A later
        // finalize replaces that provisional charge with measured usage.
        if (call("HEXISTS", key, "started:" + stale)) {
          used += Number(tokens);
          call("HSET", key, "expired_charged:" + stale, Number(tokens));
        } else {
          call("HSET", key, "reclaimed:" + stale, Number(tokens));
        }
        call("HDEL", key, "started:" + stale);
      }
      if (expired.length) call("ZREMRANGEBYSCORE", leases, "-inf", now);
      if (reclaimed > 0) {
        reserved = Math.max(reserved - reclaimed, 0);
        setReserved(call, key, reserved);
        call("HSET", key, "used_tokens", used);
      }

      if (call("HGET", key, "reservation:" + id) === null) {
        if (used + reserved + Number(requested) > Number(limit))
          return [0, used];
        call(
          "HSET",
          key,
          "reservation:" + id,
          Number(requested),
          "reserved_tokens",
          reserved + Number(requested),
        );
        call("EXPIRE", key, ttl);
      }
      call("ZADD", leases, Number(now) + Number(duration), id);
      call("EXPIRE", leases, ttl);
      return [1, used];
    },
  ),
  "storage/quota-store.QUOTA_MARK_STARTED_SCRIPT": script(
    1,
    2,
    (call, [key], [id, ttl]) => {
      if (call("HEXISTS", key, "finalized:" + id)) return 1;
      if (!call("HEXISTS", key, "reservation:" + id)) return 0;
      call("HSET", key, "started:" + id, 1);
      call("EXPIRE", key, ttl);
      return 1;
    },
  ),
  "storage/quota-store.QUOTA_FINALIZE_SCRIPT": script(
    2,
    3,
    (call, [key, leases], [committed, ttl, id]) => {
      const used = Number(call("HGET", key, "used_tokens"));
      if (call("HEXISTS", key, "finalized:" + id)) return used;
      const held = call("HGET", key, "reservation:" + id);
      const charged = call("HGET", key, "expired_charged:" + id);
      if (
        held === null &&
        charged === null &&
        !call("HEXISTS", key, "reclaimed:" + id)
      )
        return used;

      const next =
        Math.max(used - Number(charged), 0) + Math.max(Number(committed), 0);
      call("HSET", key, "used_tokens", next);
      call(
        "HDEL",
        key,
        "reservation:" + id,
        "reclaimed:" + id,
        "expired_charged:" + id,
        "started:" + id,
      );
      call("HSET", key, "finalized:" + id, Number(committed));
      call("ZREM", leases, id);
      if (held !== null) {
        const reserved = Number(call("HGET", key, "reserved_tokens"));
        setReserved(call, key, reserved - Math.max(Number(held), 0));
      }
      call("EXPIRE", key, ttl);
      return next;
    },
  ),
};

const byHash = new Map<string, Handler>();
for (const name of Object.keys(fingerprints) as (keyof typeof fingerprints)[]) {
  byHash.set(fingerprints[name], handlers[name]);
}

export function evaluate(
  call: Call,
  script: string,
  keys: string[],
  args: string[],
): unknown {
  const digest = createHash("sha256").update(script).digest("hex");
  const run = byHash.get(digest);
  if (!run) throw new Error("Unknown EVAL script");
  return run(call, keys, args);
}
