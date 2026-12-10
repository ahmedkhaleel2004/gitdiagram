// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";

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

  it("uses a token again once its reset time has passed", async () => {
    delete process.env.GITHUB_PAT;
    process.env.GITHUB_PATS = "reset-a";
    noteGitHubRateLimit(
      { Authorization: "Bearer reset-a" },
      new Response("{}", { status: 429, headers: { "retry-after": "0" } }),
    );
    // Throttling always lasts at least a second.
    expect(hasUnthrottledGitHubCredential(false)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1100));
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
