import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { askGitHub } from "../../scripts/github-graphql";

const answer = { data: { r0: { nameWithOwner: "acme/Demo" }, r1: null } };

describe("the back-fills' questions to GitHub", () => {
  const github = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    vi.stubGlobal("fetch", github);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    github.mockReset();
  });

  it.each([
    [
      "a 200 without data until the hour's budget is back",
      () =>
        Response.json(
          { errors: [{ type: "RATE_LIMITED" }] },
          {
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": String(Date.now() / 1000 + 600),
            },
          },
        ),
      601_000,
    ],
    [
      "a 429 for as long as it says",
      () => new Response("", { status: 429, headers: { "retry-after": "40" } }),
      40_000,
    ],
  ])("wait out %s", async (_name, refusal, wait) => {
    github
      .mockResolvedValueOnce(refusal())
      .mockResolvedValueOnce(Response.json(answer));
    const asked = askGitHub("token", "query { r0 }");
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(github).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(asked).resolves.toEqual(answer);
    expect(github).toHaveBeenCalledTimes(2);
  });

  it("stop at a refusal that waiting does not change", async () => {
    github.mockResolvedValue(new Response("Bad credentials", { status: 401 }));
    await expect(askGitHub("token", "query { r0 }")).rejects.toThrow(
      "GitHub GraphQL 401: Bad credentials",
    );
    expect(github).toHaveBeenCalledTimes(1);
  });
});
