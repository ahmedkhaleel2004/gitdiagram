import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { People } from "./people";

const HOUR = 60 * 60_000;
type Account = { id: number; login: string; type: string };
type Install = { account: Account | null; created: number };

/** Reading the install list, against a GitHub that behaves as measured. */
describe("People install list", () => {
  const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
  let dir: string;
  /** Newest first, like GitHub's list. */
  let installs: Install[];
  /** GitHub's count is always a few off its own list. */
  let countIsOff: number;
  let calls: string[];
  let answer: (url: URL) => Response | undefined;

  const account = (id: number): Account => ({
    id,
    login: `user-${id}`,
    type: id % 9 ? "User" : "Organization",
  });
  const install = (id: number, created = Date.now()) =>
    installs.unshift({ account: account(id), created });
  const uninstall = (id: number) => {
    installs = installs.filter((i) => i.account?.id !== id);
  };
  const file = (name: string) => join(dir, name);
  const saved = () => ({
    list: readFileSync(file("people-installs.json"), "utf8"),
    read: readFileSync(file("people-installs-read.json"), "utf8"),
  });
  const wholeReads = () => calls.filter((c) => c.endsWith("&page=1")).length;
  /** GitHub's list as the dashboard should have it. */
  const expected = () =>
    installs.flatMap((i) => (i.account ? [i.account] : []));

  /** A dashboard started on what is saved, and one read of the list. */
  function start() {
    const people = new People(
      {
        UPSTASH_REDIS_REST_URL: "http://127.0.0.1:1",
        UPSTASH_REDIS_REST_TOKEN: "",
      },
      dir,
    ) as unknown as { accounts: Account[]; readInstalls(): Promise<void> };
    calls = [];
    return people;
  }
  /** Moves the saved record back in time, as if the reads were longer ago. */
  function age(at: number, fullAt: number) {
    const read = JSON.parse(saved().read) as { gap: number };
    writeFileSync(
      file("people-installs-read.json"),
      JSON.stringify({
        ...read,
        at: Date.now() - at,
        fullAt: Date.now() - fullAt,
      }),
    );
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "gd-installs-test-"));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(
      file("app.pem"),
      privateKey.export({ type: "pkcs8", format: "pem" }),
    );
    process.env.GITHUB_CONNECT_APP_KEY = file("app.pem");
    installs = [];
    for (let id = 1; id <= 1250; id++) install(id, Date.now() - 48 * HOUR);
    installs[40] = { account: null, created: Date.now() - 48 * HOUR };
    countIsOff = 4;
    calls = [];
    answer = () => undefined;
    // Retries wait seconds; not here.
    globalThis.setTimeout = ((fn: () => void) =>
      real.setTimeout(fn, 0)) as unknown as typeof setTimeout;
    globalThis.fetch = (async (input: string) => {
      const url = new URL(input);
      calls.push(url.pathname + url.search);
      const special = answer(url);
      if (special) return special;
      if (url.pathname === "/app")
        return Response.json({
          installations_count: installs.length + countIsOff,
        });
      const since = Date.parse(url.searchParams.get("since") ?? "1970-01-01");
      const page = Number(url.searchParams.get("page"));
      return Response.json(
        installs
          .filter((i) => i.created >= since)
          .slice((page - 1) * 100, page * 100)
          .map((i) => ({
            account: i.account && { ...i.account, avatar_url: "x".repeat(900) },
          })),
      );
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    Object.assign(globalThis, real);
    delete process.env.GITHUB_CONNECT_APP_KEY;
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows a list saved by the old dashboard, then reads it all once and keeps three fields", async () => {
    // Whole GitHub accounts, one of them twice, and no record of the read.
    const old = [...expected(), account(7)].map((a) => ({
      ...a,
      node_id: "n",
    }));
    writeFileSync(file("people-installs.json"), JSON.stringify(old));
    const people = start();
    expect(people.accounts).toEqual(expected());
    await people.readInstalls();
    expect(wholeReads()).toBe(1);
    expect(people.accounts).toEqual(expected());
    // Still a plain array of accounts, which the old dashboard reads.
    expect(JSON.parse(saved().list)).toEqual(expected());
    // A null account counts for GitHub and not for the list.
    expect(JSON.parse(saved().read).gap).toBe(5);
  });

  it("asks only for new installs after that, across a restart, and ends with the same list", async () => {
    await start().readInstalls();
    age(HOUR, HOUR);
    for (let id = 2000; id < 2130; id++) install(id);
    // Someone who left and came back moves to the front, once.
    uninstall(500);
    install(500);
    const people = start();
    await people.readInstalls();
    expect(calls.map((c) => c.replace(/since=.*/, "since"))).toEqual([
      "/app",
      "/app/installations?per_page=100&page=1&since",
      "/app/installations?per_page=100&page=2&since",
    ]);
    expect(people.accounts).toEqual(expected());
    expect(JSON.parse(saved().list)).toEqual(expected());
  });

  it("asks again from five minutes before the last read", async () => {
    await start().readInstalls();
    age(HOUR, HOUR);
    const { at } = JSON.parse(saved().read) as { at: number };
    await start().readInstalls();
    const since = new URL(calls[1]!, "http://x").searchParams.get("since")!;
    expect(since).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(at - Date.parse(since)).toBeGreaterThanOrEqual(5 * 60_000);
    expect(at - Date.parse(since)).toBeLessThan(5 * 60_000 + 1000);
  });

  it("reads it all when the count shows someone left, but not within 6 hours, and daily", async () => {
    await start().readInstalls();
    uninstall(600);
    age(HOUR, 5 * HOUR);
    await start().readInstalls();
    expect(wholeReads()).toBe(0);

    age(HOUR, 7 * HOUR);
    const people = start();
    await people.readInstalls();
    expect(wholeReads()).toBe(1);
    expect(people.accounts).toEqual(expected());

    // Nobody left since: the count is off by as much as before.
    age(HOUR, 23 * HOUR);
    await start().readInstalls();
    expect(wholeReads()).toBe(0);
    age(HOUR, 25 * HOUR);
    await start().readInstalls();
    expect(wholeReads()).toBe(1);
  });

  it("keeps the good list and its time when a read fails or stops part-way", async () => {
    await start().readInstalls();
    age(HOUR, 25 * HOUR);
    const cut = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('[{"account":'));
            c.error(new Error("dropped"));
          },
        }),
      );
    install(3000);
    const before = saved();
    for (const [fails, broken] of [
      ["/app", () => new Response("", { status: 503 })],
      ["/app", () => Response.json({})],
      ["since", () => new Response("", { status: 502 })],
      ["since", cut],
    ] as const) {
      answer = (url) =>
        (
          fails === "since"
            ? url.searchParams.has("since")
            : url.pathname === fails
        )
          ? broken()
          : undefined;
      const people = start();
      const list = people.accounts;
      await expect(people.readInstalls()).rejects.toThrow();
      expect(people.accounts).toBe(list);
      expect(saved()).toEqual(before);
    }

    // The new installs came in, then the daily whole read broke on a later page.
    for (const broken of [
      cut,
      () => new Response("", { status: 500 }),
      () => Response.json([]),
    ]) {
      answer = (url) =>
        !url.searchParams.has("since") &&
        Number(url.searchParams.get("page")) >= 8
          ? broken()
          : undefined;
      const people = start();
      await expect(people.readInstalls()).rejects.toThrow();
      expect(people.accounts).toEqual(expected());
      expect(JSON.parse(saved().list)).toEqual(expected());
      expect(JSON.parse(saved().read).fullAt).toBe(
        JSON.parse(before.read).fullAt,
      );
    }
  });

  it("gets past a page that fails twice", async () => {
    let failures = 2;
    answer = (url) =>
      url.searchParams.get("page") === "3" && failures-- > 0
        ? new Response("", { status: 502 })
        : undefined;
    const people = start();
    await people.readInstalls();
    expect(people.accounts).toEqual(expected());
  });

  it("stops at once when GitHub refuses the app", async () => {
    answer = () => new Response("", { status: 401 });
    const people = start();
    await expect(people.readInstalls()).rejects.toThrow("GitHub 401");
    expect(calls).toEqual(["/app"]);
  });
});
