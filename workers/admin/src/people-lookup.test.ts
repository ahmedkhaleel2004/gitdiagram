import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { People } from "./people";

/** Looking up public profiles, against a GitHub that refuses some requests. */
describe("People profile lookup", () => {
  const realFetch = globalThis.fetch;
  let dir: string;
  let token: string;
  let used: Array<string | null>;
  let answer: () => Response;
  let gh: ReturnType<typeof spyOn>;

  const alice = { key: "1", login: "alice", type: "User" };
  const profile = {
    login: "alice",
    databaseId: 1,
    name: "Alice",
    followers: { totalCount: 9 },
  };
  const good = () => Response.json({ data: { a0: profile } });

  function start() {
    return new People(
      {
        UPSTASH_REDIS_REST_URL: "http://127.0.0.1:1",
        UPSTASH_REDIS_REST_TOKEN: "",
      },
      dir,
    ) as unknown as {
      profiles: Record<string, { name: string | null; followers: number }>;
      lookUp(batch: Array<typeof alice>): Promise<void>;
    };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gd-lookup-test-"));
    token = "first";
    used = [];
    answer = good;
    gh = spyOn(Bun, "spawnSync").mockImplementation((() => ({
      stdout: Buffer.from(token),
    })) as unknown as typeof Bun.spawnSync);
    globalThis.fetch = (async (_: string, init: RequestInit) => {
      used.push(new Headers(init.headers).get("Authorization"));
      return answer();
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    gh.mockRestore();
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the saved profiles when GitHub answers 200 with only an error", async () => {
    const people = start();
    await people.lookUp([alice]);
    const before = structuredClone(people.profiles);
    expect(before["1"]).toMatchObject({ name: "Alice", followers: 9 });

    answer = () =>
      Response.json({ errors: [{ message: "API rate limit exceeded" }] });
    await expect(people.lookUp([alice])).rejects.toThrow(
      "API rate limit exceeded",
    );
    expect(people.profiles).toEqual(before);
  });

  it("still keeps the good accounts when one no longer exists", async () => {
    const people = start();
    answer = () =>
      Response.json({
        data: { a0: profile, a1: null },
        errors: [{ type: "NOT_FOUND", message: "Could not resolve" }],
      });
    await people.lookUp([alice, { key: "2", login: "gone", type: "User" }]);
    expect(people.profiles["1"]?.name).toBe("Alice");
    expect(people.profiles["2"]?.name).toBeNull();
  });

  it("reads gh's token again after GitHub refuses the one it has", async () => {
    const people = start();
    await people.lookUp([alice]);
    token = "second";
    answer = () => new Response("", { status: 401 });
    await expect(people.lookUp([alice])).rejects.toThrow("401");
    answer = good;
    await people.lookUp([alice]);
    expect(used).toEqual(["Bearer first", "Bearer first", "Bearer second"]);
  });
});
