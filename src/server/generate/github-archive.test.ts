import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGithubData } from "./github";
import { startRepositoryArchive } from "./repository-archive";

vi.mock("./repository-archive", () => ({ startRepositoryArchive: vi.fn() }));
vi.mock("../github-auth", () => ({
  getGitHubApiHeaders: async ({ githubPat }: { githubPat?: string }) => ({
    Authorization: `Bearer ${githubPat ?? "server"}`,
  }),
  hasUnthrottledGitHubCredential: () => false,
  noteGitHubRateLimit: () => undefined,
}));

const settings = { keepFromArchive: () => 1 };
const never = new Promise<boolean>(() => undefined);

function archived(
  files: Record<string, string>,
  done: Promise<boolean> = Promise.resolve(true),
  commit: string | null = null,
) {
  const archive = {
    startedAt: Date.now(),
    done,
    entries: Object.entries(files).map(([path, body]) => ({
      path,
      type: "blob" as const,
      size: body.length,
    })),
    files: new Map(
      Object.entries(files).map(([path, body]) => [
        path,
        new TextEncoder().encode(body),
      ]),
    ),
    leftOut: { longPaths: 0, deepPaths: 0 },
    commit: () => commit,
    stop: vi.fn(),
  };
  vi.mocked(startRepositoryArchive).mockReset().mockReturnValue(archive);
  return archive;
}

/** GitHub's API, listing `tree`; returns the addresses asked for. */
function github(options: { isPrivate?: boolean; tree?: string[] } = {}) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(url.replace("https://api.github.com/repos/o/r", ""));
      if (url.includes("/git/trees/"))
        return Response.json({
          tree: (options.tree ?? []).map((path) => ({ path, type: "blob" })),
        });
      if (url.endsWith("/readme")) return new Response(null, { status: 404 });
      return Response.json({
        default_branch: "main",
        private: Boolean(options.isPrivate),
      });
    }),
  );
  return asked;
}
const read = (githubPat?: string) =>
  getGithubData("o", "r", githubPat, undefined, settings);

describe("a repository in one download", () => {
  it("needs nothing from the API but that it is public", async () => {
    archived({ "README.md": "# Hi", "src/main.ts": "x", "logo.png": "x" });
    const asked = github();
    expect(await read()).toMatchObject({
      fileTree: "README.md\nsrc/main.ts",
      readme: "# Hi",
      treeTruncated: false,
    });
    expect(asked).toEqual([""]);
    // Asked for with no credentials: only a public repository answers.
    expect(
      vi.mocked(startRepositoryArchive).mock.lastCall![0].headers,
    ).toBeUndefined();
  });

  it("asks the API for a README the archive lacks", async () => {
    archived({ "a.ts": "x" });
    const asked = github();
    expect((await read()).readme).toBe("");
    expect(asked).toEqual(["", "/readme"]);
  });

  it.each([
    ["none arrives", Promise.resolve(false)],
    ["it is slower than the listing", never],
  ])("lists the tree as before when %s", async (_, done) => {
    const archive = archived({ "a.ts": "x" }, done);
    github({ tree: ["b.ts"] });
    const data = await read();
    expect(data.fileTree).toBe("b.ts");
    // What arrives meanwhile is still used (repository-evidence.ts).
    expect(data.archive).toBe(archive);
  });

  it("draws from the archive when the API refuses the listing", async () => {
    archived(
      { "a.ts": "x", "README.md": "Hi" },
      new Promise((resolve) => setTimeout(() => resolve(true), 30)),
    );
    github();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (...request) =>
      String(request[0]).includes("/git/trees/")
        ? new Response("limited", { status: 403 })
        : answer(...request),
    );
    expect((await read()).readme).toBe("Hi");
    vi.mocked(console.error).mockRestore();
  });

  it("stops a slow download when the API refuses the listing", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const archive = archived({ "a.ts": "x" }, never);
    github();
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (...request) =>
      String(request[0]).includes("/git/trees/")
        ? new Response("limited", { status: 403 })
        : answer(...request),
    );
    const result = expect(read()).rejects.toMatchObject({ status: 403 });
    await vi.advanceTimersByTimeAsync(3_000);
    await result;
    expect(archive.stop).toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
    vi.useRealTimers();
  });

  it("gives an anonymous caller nothing of a private repository", async () => {
    const archive = archived({ "secret.ts": "x" });
    const asked = github({ isPrivate: true });
    await expect(read()).rejects.toThrow("GitHub token");
    expect(archive.stop).toHaveBeenCalled();
    expect(startRepositoryArchive).toHaveBeenCalledOnce();
    expect(asked).toEqual([""]);
  });

  it("downloads a private one with its caller's own token", async () => {
    archived({ "a.ts": "x", "README.md": "Ours" });
    github({ isPrivate: true });
    expect(await read("visitor")).toMatchObject({
      fileTree: "a.ts\nREADME.md",
      readme: "Ours",
      isPrivate: true,
    });
    expect(vi.mocked(startRepositoryArchive).mock.lastCall![0].headers).toEqual(
      { Authorization: "Bearer visitor" },
    );
  });

  it("downloads nothing for a caller that does not ask", async () => {
    archived({});
    github({ tree: ["a.ts"] });
    await getGithubData("o", "r");
    expect(startRepositoryArchive).not.toHaveBeenCalled();
  });
});

describe("public archives during a REST outage", () => {
  const oid = "a".repeat(40);
  const repository = {
    nameWithOwner: "O/R",
    visibility: "PUBLIC",
    defaultBranchRef: { name: "trunk", target: { oid } },
    stargazerCount: 42,
    description: "About",
    primaryLanguage: { name: "TypeScript" },
    repositoryTopics: { nodes: [{ topic: { name: "demo" } }] },
  };
  const files = { "README.md": "Hello", "main.ts": "x" };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    archived(files, Promise.resolve(true), oid);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function outage(answer: unknown, headers?: HeadersInit) {
    const request = vi.fn(async (url: string, init: RequestInit) => {
      if (url === "https://api.github.com/graphql") {
        expect(new Headers(init.headers).get("authorization")).toBe(
          "Bearer server",
        );
        return Response.json(answer);
      }
      return new Response(null, { status: 503, headers });
    });
    vi.stubGlobal("fetch", request);
    return request;
  }

  it("verifies the public HEAD through GraphQL after both REST attempts fail", async () => {
    const request = outage({ data: { repository } });
    const result = read();
    await vi.advanceTimersByTimeAsync(1100);
    expect(await result).toMatchObject({
      isPrivate: false,
      fullName: "O/R",
      defaultBranch: "trunk",
      stargazerCount: 42,
      description: "About",
      language: "TypeScript",
      topics: ["demo"],
      readme: "Hello",
      fileTree: "README.md\nmain.ts",
    });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/o/r",
      "https://api.github.com/repos/o/r",
      "https://api.github.com/graphql",
    ]);
  });

  it.each([
    { visibility: "PRIVATE" },
    { visibility: "INTERNAL" },
    { visibility: null },
    { nameWithOwner: "other/r" },
    { defaultBranchRef: { name: "main", target: { oid: "b".repeat(40) } } },
  ])("keeps the original error for unverified metadata %j", async (change) => {
    const request = outage({
      data: { repository: { ...repository, ...change } },
    });
    const result = expect(read()).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1100);
    await result;
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects partial GraphQL results", async () => {
    outage({ errors: [{ message: "failed" }], data: { repository } });
    const result = expect(read()).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1100);
    await result;
  });

  it.each(["caller", "unfinished", "limited"])(
    "skips GraphQL when %s",
    async (reason) => {
      if (reason === "unfinished") archived(files, never, oid);
      const request = outage(
        { data: { repository } },
        reason === "limited" ? { "retry-after": "10" } : undefined,
      );
      const result = expect(
        read(reason === "caller" ? "visitor" : undefined),
      ).rejects.toMatchObject({ status: 503 });
      await vi.advanceTimersByTimeAsync(1100);
      await result;
      expect(request).toHaveBeenCalledTimes(reason === "limited" ? 1 : 2);
    },
  );
});
