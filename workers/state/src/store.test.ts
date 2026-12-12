import { expect, test } from "bun:test";

import { fixture } from "./scripts-fixture";
import { Store } from "./store";

test("conditional SET, millisecond TTLs and one-time ticket claims", () => {
  const { call, advance, now } = fixture();
  expect(call("TTL", "key")).toBe(-2);
  expect(call("SET", "key", "first", "nx", "px", 1500)).toBe("OK");
  expect(call("TTL", "key")).toBe(2);
  advance(1);
  expect(call("SET", "key", "second", "EX", 5, "NX")).toBeNull();
  expect(call("PTTL", "key")).toBe(1499);
  expect(call("TTL", "key")).toBe(1);
  expect(call("GET", "key")).toBe("first");
  advance(1499);
  expect(call("SET", "key", "third", "XX")).toBeNull();
  expect(call("SET", "key", "third", "EX", 30, "NX")).toBe("OK");
  expect(call("PEXPIREAT", "key", now + 1550)).toBe(1);
  expect(call("PTTL", "key")).toBe(50);
  expect(call("GETDEL", "key")).toBe("third");
  expect(call("GETDEL", "key")).toBeNull();
  expect(call("EXPIRE", "key", 1)).toBe(0);
  expect(call("SET", "key", "")).toBe("OK");
  expect(call("GET", "key")).toBe("");
  expect(call("PEXPIRE", "key", 0)).toBe(1);
  expect(call("TYPE", "key")).toBe("none");
});

test("counters retain expiry, plain SET resets it and multi-key reads preserve order", () => {
  const { call, advance } = fixture();
  expect(call("INCR", "n")).toBe(1);
  expect(call("expire", "n", 5)).toBe(1);
  expect(call("DECR", "n")).toBe(0);
  expect(call("DECR", "n")).toBe(-1);
  expect(call("PTTL", "n")).toBe(5000);
  call("HSET", "h", "f", "data");
  call("SET", "stale", "x", "PX", 5);
  advance(5);
  expect(call("MGET", "h", "n", "stale", "n", "absent")).toEqual([
    null,
    "-1",
    null,
    "-1",
    null,
  ]);
  expect(call("EXISTS", "n", "n", "h", "absent")).toBe(3);
  call("SET", "n", 2);
  expect(call("TTL", "n")).toBe(-1);
  expect(call("DEL", "n", "n", "h", "stale")).toBe(2);
  expect(call("DBSIZE")).toBe(0);
});

test("collections vanish when empty, replaced or expired, including child rows", () => {
  const { call, store, advance, db, sql } = fixture();
  call("HSET", "h", "field", "old");
  call("ZADD", "z", 2, "old");
  call("RPUSH", "l", "old");
  call("SET", "persistent", "value");
  for (const key of ["h", "z", "l"]) call("PEXPIRE", key, 100);
  advance(100);
  expect(call("DBSIZE")).toBe(1);
  store.reap(2);
  expect(db.query("SELECT count(*) AS n FROM entries").get()).toEqual({ n: 2 });
  expect(call("HSET", "h", "new", "fresh")).toBe(1);
  expect(call("HGETALL", "h")).toEqual(["new", "fresh"]);
  expect(call("ZCARD", "z")).toBe(0);
  expect(call("LRANGE", "l", 0, -1)).toEqual([]);
  expect(call("SET", "h", "replace")).toBe("OK");
  expect(call("DEL", "h")).toBe(1);
  expect(call("HGETALL", "h")).toEqual([]);
  const reopened = new Store(sql);
  expect(reopened.call("GET", "persistent")).toBe("value");
  for (const table of ["fields", "scores", "items"])
    expect(db.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({
      n: 0,
    });
});

test("hash mutations count newly added fields exactly once and keep literal values", () => {
  const { call } = fixture();
  expect(call("HSET", "h", "f", "old", "f", "last", "empty", "")).toBe(2);
  expect(call("HSET", "h", "f", "latest", "json", '{"n":1}')).toBe(1);
  expect(call("HLEN", "h")).toBe(3);
  expect(call("HEXISTS", "h", "empty")).toBe(1);
  expect(call("HMGET", "h", "f", "missing", "f", "empty")).toEqual([
    "latest",
    null,
    "latest",
    "",
  ]);
  expect((call("HVALS", "h") as string[]).sort()).toEqual([
    "",
    "latest",
    '{"n":1}',
  ]);
  expect(call("HINCRBY", "h", "n", 3)).toBe(3);
  expect(call("HINCRBY", "h", "n", -7)).toBe(-4);
  expect(call("HGET", "h", "n")).toBe("-4");
  expect(call("HDEL", "h", "n", "n", "json", "empty", "f")).toBe(4);
  expect(call("TYPE", "h")).toBe("none");
});

test("large hash import, snapshot, incremental reads and deletes fit SQL binding limits", () => {
  const { call } = fixture();
  const fields = Array.from({ length: 10_000 }, (_, i) =>
    String(i).padStart(5, "0"),
  );
  const pairs = fields.flatMap((key) => [key, `owner/${key}`]);
  expect(call("HSET", "people", ...pairs)).toBe(10_000);
  expect(call("HSET", "people", ...pairs)).toBe(0);
  expect(call("HGETALL", "people")).toEqual(pairs);
  const changes = fields.slice().reverse();
  expect(call("HMGET", "people", ...changes)).toEqual(
    changes.map((key) => `owner/${key}`),
  );
  expect(call("HDEL", "people", ...fields)).toBe(10_000);
  expect(call("EXISTS", "people")).toBe(0);
});

test("sorted sets handle ties, changed scores, inclusive lease cutoffs and bounded reads", () => {
  const { call } = fixture();
  expect(call("ZADD", "leases", 3, "c", 2, "b", 2, "a", 5, "c")).toBe(3);
  expect(call("ZADD", "leases", 2.5, "c")).toBe(0);
  expect(call("ZRANGE", "leases", 0, -1, "WITHSCORES")).toEqual([
    "a",
    "2",
    "b",
    "2",
    "c",
    "2.5",
  ]);
  expect(call("ZRANGE", "leases", -2, -1)).toEqual(["b", "c"]);
  expect(call("ZRANGEBYSCORE", "leases", "-inf", 2, "LIMIT", 1, 1)).toEqual([
    "b",
  ]);
  expect(call("ZRANGEBYSCORE", "leases", "(2", "+inf")).toEqual(["c"]);
  expect(call("ZCOUNT", "leases", 2, "+inf")).toBe(3);
  expect(call("ZREMRANGEBYSCORE", "leases", "-inf", 2)).toBe(2);
  expect(call("ZCARD", "leases")).toBe(1);
  expect(call("ZREM", "leases", "a", "c", "c")).toBe(1);
  expect(call("EXISTS", "leases")).toBe(0);
  call("ZADD", "leases", 123, "a");
  expect(call("ZREMRANGEBYSCORE", "leases", "-inf", "+inf")).toBe(1);
  expect(call("TYPE", "leases")).toBe("none");
});

test("list pushes, trims and negative offsets preserve feed order", () => {
  const { call } = fixture();
  expect(call("RPUSH", "feed", "a", "b", "c")).toBe(3);
  expect(call("LPUSH", "feed", "x", "y")).toBe(5);
  expect(call("LRANGE", "feed", -100, 1)).toEqual(["y", "x"]);
  expect(call("LRANGE", "feed", 0, -6)).toEqual([]);
  expect(call("LTRIM", "feed", -2, -1)).toBe("OK");
  expect(call("LPUSH", "feed", "new")).toBe(3);
  expect(call("LRANGE", "feed", 0, -1)).toEqual(["new", "b", "c"]);
  expect(call("LTRIM", "feed", 0, 1)).toBe("OK");
  expect(call("RPUSH", "feed", "last")).toBe(3);
  expect(call("LRANGE", "feed", 0, 100)).toEqual(["new", "b", "last"]);
  expect(call("LTRIM", "feed", 5, 1)).toBe("OK");
  expect(call("EXISTS", "feed")).toBe(0);
});

test("wrong types and malformed writes fail closed and roll back a script", () => {
  const { call, db, store } = fixture();
  call("SET", "n", "01");
  expect(() => call("INCR", "n")).toThrow("integer");
  expect(() => call("HGET", "n", "f")).toThrow("WRONGTYPE");
  expect(() => call("SET", "n", "value", "NX", "EX", 0)).toThrow();
  expect(() => call("ZADD", "bad", 1, "a", "NaN", "b")).toThrow();
  expect(() => call("HSET", "bad", "f")).toThrow();
  expect(() => call("EVAL", "bad", 0)).toThrow();
  expect(call("DBSIZE")).toBe(1);
  const script = db.transaction(() => {
    store.call("HSET", "quota", "tokens", 100);
    store.call("INCR", "n");
  });
  expect(script).toThrow("integer");
  expect(call("EXISTS", "quota")).toBe(0);
  expect(call("GET", "n")).toBe("01");
});

test("test namespaces can enumerate live keys with prefix patterns", () => {
  const { call, advance } = fixture();
  call("SET", "prefix:a", 1);
  call("SET", "prefix:b", 2);
  call("SET", "other", 3);
  call("SET", "prefix:c", 4, "PX", 1);
  advance(1);
  expect(call("KEYS", "prefix:*")).toEqual(["prefix:a", "prefix:b"]);
  expect(call("SCAN", 0, "MATCH", "prefix:*", "COUNT", 1)).toEqual([
    "1",
    ["prefix:a"],
  ]);
  expect(call("SCAN", 1, "MATCH", "prefix:*", "COUNT", 2)).toEqual([
    "0",
    ["prefix:b"],
  ]);
});
