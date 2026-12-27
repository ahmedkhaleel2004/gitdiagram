// @vitest-environment node
import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getGitHubApiHeaders,
  hasUnthrottledGitHubCredential,
  noteGitHubRateLimit,
  readGitHubPatPool,
} from "~/server/github-auth";

const originalGithubPat = process.env.GITHUB_PAT;
const originalGithubPats = process.env.GITHUB_PATS;

afterEach(() => {
  if (originalGithubPat === undefined) delete process.env.GITHUB_PAT;
  else process.env.GITHUB_PAT = originalGithubPat;
  if (originalGithubPats === undefined) delete process.env.GITHUB_PATS;
  else process.env.GITHUB_PATS = originalGithubPats;
  vi.useRealTimers();
});

describe("readGitHubPatPool", () => {
  it("uses a standalone GITHUB_PAT and deduplicates pooled tokens", () => {
    process.env.GITHUB_PAT = "single";
    process.env.GITHUB_PATS = "pooled, single\npooled";

    expect(readGitHubPatPool()).toEqual(["pooled", "single"]);
  });

  it("does not drop GITHUB_PAT when GITHUB_PATS is unset", () => {
    process.env.GITHUB_PAT = "single";
    delete process.env.GITHUB_PATS;

    expect(readGitHubPatPool()).toEqual(["single"]);
  });

  it("round-robins the fallback PAT pool", async () => {
    delete process.env.GITHUB_PAT;
    process.env.GITHUB_PATS = "first,second";

    const headers = await Promise.all([
      getGitHubApiHeaders({ allowGitHubAppAuth: false }),
      getGitHubApiHeaders({ allowGitHubAppAuth: false }),
      getGitHubApiHeaders({ allowGitHubAppAuth: false }),
    ]);

    const [one, two, three] = headers.map((value) => value.Authorization);
    expect(new Set([one, two])).toEqual(
      new Set(["Bearer first", "Bearer second"]),
    );
    expect(three).toBe(one);
  });

  it("keeps an explicit request PAT ahead of the fallback pool", async () => {
    process.env.GITHUB_PATS = "fallback";

    await expect(
      getGitHubApiHeaders({
        githubPat: "request-token",
        allowGitHubAppAuth: false,
      }),
    ).resolves.toMatchObject({
      Authorization: "Bearer request-token",
    });
  });
});

describe("throttled server credentials", () => {
  const spent = (resetSeconds: number) =>
    new Response("{}", {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(resetSeconds),
      },
    });

  it("skips a spent token until GitHub's reset time", async () => {
    delete process.env.GITHUB_PAT;
    process.env.GITHUB_PATS = "spent-a,fresh-b";
    const inAnHour = Math.floor(Date.now() / 1000) + 3600;
    noteGitHubRateLimit({ Authorization: "Bearer spent-a" }, spent(inAnHour));

    const headers = await Promise.all(
      [1, 2, 3].map(() => getGitHubApiHeaders({ allowGitHubAppAuth: false })),
    );
    expect(headers.map((value) => value.Authorization)).toEqual([
      "Bearer fresh-b",
      "Bearer fresh-b",
      "Bearer fresh-b",
    ]);
    expect(hasUnthrottledGitHubCredential(false)).toBe(true);

    noteGitHubRateLimit({ Authorization: "Bearer fresh-b" }, spent(inAnHour));
    expect(hasUnthrottledGitHubCredential(false)).toBe(false);
  });

  it("uses a token again once its reset time has passed", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    delete process.env.GITHUB_PAT;
    process.env.GITHUB_PATS = "reset-a";
    noteGitHubRateLimit(
      { Authorization: "Bearer reset-a" },
      new Response("{}", { status: 429, headers: { "retry-after": "0" } }),
    );
    // Throttling always lasts at least a second.
    expect(hasUnthrottledGitHubCredential(false)).toBe(false);
    vi.setSystemTime(Date.now() + 1100);
    expect(hasUnthrottledGitHubCredential(false)).toBe(true);
  });

  it("ignores visitor tokens and ordinary answers", () => {
    delete process.env.GITHUB_PAT;
    process.env.GITHUB_PATS = "ours";
    const inAnHour = Math.floor(Date.now() / 1000) + 3600;
    noteGitHubRateLimit({ Authorization: "Bearer visitor" }, spent(inAnHour));
    noteGitHubRateLimit(
      { Authorization: "Bearer ours" },
      new Response("{}", {
        status: 403,
        headers: { "x-ratelimit-remaining": "12" },
      }),
    );
    expect(hasUnthrottledGitHubCredential(false)).toBe(true);
  });
});

describe("the GitHub App before it has a token", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("lets a ready token take the read, and is used once its own is here", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    vi.stubEnv("GITHUB_PATS", "ready");
    vi.stubEnv("GITHUB_PAT", "");
    vi.stubEnv("GITHUB_CLIENT_ID", "app");
    vi.stubEnv("GITHUB_INSTALLATION_ID", "1");
    vi.stubEnv(
      "GITHUB_PRIVATE_KEY",
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    );
    let answer!: (response: Response) => void;
    const fetchMock = vi.fn(
      (_url: string, _init: RequestInit) =>
        new Promise<Response>((resolve) => (answer = resolve)),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const auth = await import("~/server/github-auth");
    const read = async () => (await auth.getGitHubApiHeaders()).Authorization;

    // Both turns of the round: neither waits for GitHub.
    expect(await read()).toBe("Bearer ready");
    expect(await read()).toBe("Bearer ready");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // It asks as the App: a token of its own, signed with its key.
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://api.github.com/app/installations/1/access_tokens",
    );
    const headers = new Headers(init.headers);
    expect(headers.get("accept")).toBe("application/vnd.github+json");
    expect(headers.get("x-github-api-version")).toBe("2022-11-28");
    const [header, payload, signature] = headers
      .get("authorization")!
      .replace("Bearer ", "")
      .split(".") as [string, string, string];
    const read64 = (part: string) =>
      JSON.parse(Buffer.from(part, "base64url").toString()) as unknown;
    expect(read64(header)).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = read64(payload) as { iat: number; exp: number };
    expect(claims).toMatchObject({ iss: "app" });
    expect(claims.exp - claims.iat).toBe(600);
    expect(
      createVerify("RSA-SHA256")
        .update(`${header}.${payload}`)
        .verify(publicKey, signature, "base64url"),
    ).toBe(true);

    answer(
      Response.json({
        token: "installation",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    );
    await vi.waitFor(async () =>
      expect([await read(), await read()].sort()).toEqual([
        "Bearer installation",
        "Bearer ready",
      ]),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
