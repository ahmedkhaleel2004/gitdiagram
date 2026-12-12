import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startTestRedis, type TestRedis } from "~/server/explainer/test-redis";
import { readHashSnapshot } from "~/server/storage/hash-snapshot";
import { recordSignIn } from "./people";

let redis: TestRedis;
vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/upstash", () => ({
  upstashEval: (params: Parameters<TestRedis["eval"]>[0]) => redis.eval(params),
}));
beforeAll(async () => {
  redis = await startTestRedis();
});
afterAll(async () => {
  await redis.clear("people:v1*");
  await redis.stop();
});

it("catches new and repeat sign-ins without downloading the directory again", async () => {
  const key = "people:v1";
  const alice = { id: 42, login: "alice" };
  await redis.command([
    "HSET",
    key,
    "42",
    JSON.stringify({ ...alice, n: 1, first: 20 }),
  ]);
  const initial = await readHashSnapshot(redis.command, key);
  await recordSignIn(alice);
  await recordSignIn({ id: 5, login: "bob" });
  const calls: unknown[][] = [];
  const next = await readHashSnapshot(
    <T>(args: unknown[]) => {
      calls.push(args);
      return redis.command<T>(args);
    },
    key,
    initial,
  );
  expect(calls.map((c) => c[0])).toEqual(["GET", "ZRANGEBYSCORE", "HMGET"]);
  expect(JSON.parse(next.rows["42"]!)).toMatchObject({
    ...alice,
    n: 2,
    first: 20,
  });
  expect(JSON.parse(next.rows["5"]!)).toMatchObject({ login: "bob", n: 1 });
  expect(next.rows).toEqual((await readHashSnapshot(redis.command, key)).rows);
  expect(Object.keys(initial.rows)).toEqual(["42"]);
});
