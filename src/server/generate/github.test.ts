import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getGitHubApiHeaders, hasUnthrottledGitHubCredential } = vi.hoisted(
  () => ({
    getGitHubApiHeaders: vi.fn(),
    hasUnthrottledGitHubCredential: vi.fn(),
  }),
);

vi.mock("~/server/github-auth", () => ({
  getGitHubApiHeaders,
  hasUnthrottledGitHubCredential,
  noteGitHubRateLimit: () => undefined,
}));

import { createHash } from "node:crypto";

import {
  EMPTY_REPOSITORY_ERROR,
  GITHUB_REQUEST_TIMEOUT_MS,
  getGithubData,
  MAX_README_BYTES,
  REPOSITORY_TOO_LARGE_ERROR,
} from "~/server/generate/github";

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createGitHubFetch(
  tree: unknown,
  readme: unknown = {
    size: 6,
    content: Buffer.from("# Demo").toString("base64"),
    encoding: "base64",
  },
) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/repos/acme/demo")) {
      return jsonResponse({
        default_branch: "main",
        private: false,
        stargazers_count: 42,
      });
    }
    if (url.includes("/git/trees/main?recursive=1")) {
      return jsonResponse(tree);
    }
    if (url.endsWith("/repos/acme/demo/readme")) {
      return jsonResponse(readme);
    }
    throw new Error(`Unexpected GitHub URL: ${url}`);
  });
}

describe("getGithubData repository input bounds", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // The GitHub client logs structured JSON on failures and public fallbacks;
    // keep it out of the test output.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    getGitHubApiHeaders.mockReset();
    getGitHubApiHeaders.mockResolvedValue({
      Accept: "application/vnd.github+json",
    });
    hasUnthrottledGitHubCredential.mockReset();
    hasUnthrottledGitHubCredential.mockReturnValue(false);
  });

  it("keeps GitHub's partial listing of a truncated recursive tree", async () => {
    const fetchMock = createGitHubFetch({
      truncated: true,
      tree: [{ path: "src/main.ts", type: "blob" }],
    });
    vi.stubGlobal("fetch", fetchMock);

    const data = await getGithubData("acme", "demo");

    // Reading the missing top level failed (this mock knows no such URL), so
    // the listing stays as GitHub returned it, still marked partial.
    expect(data.fileTree).toBe("src/main.ts");
    expect(data.pathTypes.get("src/main.ts")).toBe("blob");
    expect(data.treeTruncated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("fills in top-level folders a truncated listing left out, one level deep", async () => {
    const sha = (char: string) => char.repeat(40);
    const base = createGitHubFetch({
      truncated: true,
      tree: [
        { path: "src", type: "tree", sha: sha("1") },
        {
          path: "src/main.ts",
          type: "blob",
          sha: sha("2"),
          size: 10,
          mode: "100644",
        },
      ],
    });
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/git/trees/main"))
        return jsonResponse({
          truncated: false,
          tree: [
            { path: "src", type: "tree", sha: sha("1") },
            { path: "web", type: "tree", sha: sha("3") },
            { path: "worker", type: "tree", sha: sha("4") },
            {
              path: "package.json",
              type: "blob",
              sha: sha("5"),
              size: 20,
              mode: "100644",
            },
          ],
        });
      if (url.endsWith(`/git/trees/${sha("3")}`))
        return jsonResponse({
          truncated: false,
          tree: [
            {
              path: "server.ts",
              type: "blob",
              sha: sha("6"),
              size: 30,
              mode: "100644",
            },
            { path: "components", type: "tree", sha: sha("7") },
          ],
        });
      if (url.endsWith(`/git/trees/${sha("4")}`))
        return jsonResponse({ message: "boom" }, 500);
      return base(input);
    });
    vi.stubGlobal("fetch", fetchMock);

    const data = await getGithubData("acme", "demo");

    expect(data.treeTruncated).toBe(true);
    expect(data.fileTree.split("\n")).toEqual([
      "src",
      "src/main.ts",
      "web",
      "worker",
      "package.json",
      "web/server.ts",
      "web/components",
    ]);
    expect(data.pathTypes.get("web/components")).toBe("tree");
    expect(data.sourceBlobs?.get("web/server.ts")).toEqual({
      sha: sha("6"),
      size: 30,
    });
    // The folder already listed is not read again.
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes(sha("1"))),
    ).toEqual([]);
  });

  it("does not read more of a complete listing", async () => {
    const fetchMock = createGitHubFetch({
      truncated: false,
      tree: [{ path: "src/main.ts", type: "blob" }],
    });
    vi.stubGlobal("fetch", fetchMock);

    const data = await getGithubData("acme", "demo");

    expect(data.treeTruncated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("accepts a file tree far larger than the model prompt excerpt", async () => {
    const paths = Array.from(
      { length: 40_000 },
      (_, index) => `packages/module-${index}/src/implementation-${index}.ts`,
    );
    const fetchMock = createGitHubFetch({
      truncated: false,
      tree: paths.map((path) => ({ path, type: "blob" })),
    });
    vi.stubGlobal("fetch", fetchMock);

    const data = await getGithubData("acme", "demo");

    expect(data.fileTree.length).toBeGreaterThan(1_000_000);
    expect(data.pathTypes.size).toBe(paths.length);
  });

  it("rejects an oversized README from GitHub's size metadata", async () => {
    const fetchMock = createGitHubFetch(
      { truncated: false, tree: [{ path: "src/main.ts" }] },
      {
        size: MAX_README_BYTES + 1,
        content: Buffer.from("# Demo").toString("base64"),
        encoding: "base64",
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      REPOSITORY_TOO_LARGE_ERROR,
    );
  });

  it("rejects oversized README bytes when size metadata is missing or false", async () => {
    const oversizedReadme = "é".repeat(Math.floor(MAX_README_BYTES / 2) + 1);
    const fetchMock = createGitHubFetch(
      { truncated: false, tree: [{ path: "src/main.ts" }] },
      {
        size: "unknown",
        content: Buffer.from(oversizedReadme).toString("base64"),
        encoding: "base64",
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      REPOSITORY_TOO_LARGE_ERROR,
    );
  });

  it("bounds malformed encoded content before decoding it", async () => {
    const fetchMock = createGitHubFetch(
      { truncated: false, tree: [{ path: "src/main.ts" }] },
      {
        content: "A".repeat(MAX_README_BYTES * 2 + 1),
        encoding: "base64",
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      REPOSITORY_TOO_LARGE_ERROR,
    );
  });

  it("ignores malformed and excluded tree entries while preserving valid data", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = createGitHubFetch({
      truncated: false,
      tree: [
        { path: 42 },
        {},
        { path: "node_modules/pkg/index.js" },
        { path: "logs/debug.log" },
        { path: "src/user.login.ts", type: "blob" },
        { path: "src/main.ts", type: "blob" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).resolves.toEqual({
      defaultBranch: "main",
      fileTree: "src/user.login.ts\nsrc/main.ts",
      sourceBlobs: new Map(),
      readme: "# Demo",
      isPrivate: false,
      stargazerCount: 42,
      pathTypes: new Map([
        ["src/user.login.ts", "blob"],
        ["src/main.ts", "blob"],
      ]),
      treeTruncated: false,
    });
    expect(timeoutSpy).toHaveBeenCalledTimes(3);
    expect(timeoutSpy).toHaveBeenCalledWith(GITHUB_REQUEST_TIMEOUT_MS);
  });

  it("still ingests a repository that has no README", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/demo")) {
        return jsonResponse({
          default_branch: "main",
          private: false,
          stargazers_count: 42,
        });
      }
      if (url.includes("/git/trees/main?recursive=1")) {
        return jsonResponse({
          truncated: false,
          tree: [{ path: "src/main.ts", type: "blob" }],
        });
      }
      if (url.endsWith("/repos/acme/demo/readme")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      throw new Error(`Unexpected GitHub URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
      fileTree: "src/main.ts",
      readme: "",
    });
  });

  it("passes the repository's display metadata through", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/demo")) {
        return jsonResponse({
          default_branch: "main",
          private: false,
          description: "Demo app",
          language: "TypeScript",
          topics: ["cli", 3],
        });
      }
      if (url.includes("/git/trees/main?recursive=1")) {
        return jsonResponse({
          truncated: false,
          tree: [{ path: "src/main.ts", type: "blob" }],
        });
      }
      return jsonResponse({ message: "Not Found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
      description: "Demo app",
      language: "TypeScript",
      topics: ["cli"],
    });
  });

  it("still fails when the README exists but is oversized", async () => {
    const fetchMock = createGitHubFetch(
      { truncated: false, tree: [{ path: "src/main.ts", type: "blob" }] },
      { size: MAX_README_BYTES + 1, content: "abc", encoding: "base64" },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      REPOSITORY_TOO_LARGE_ERROR,
    );
  });

  it("keeps source files whose names merely contain an excluded extension", async () => {
    const fetchMock = createGitHubFetch({
      truncated: false,
      tree: [
        // Each of these was dropped when extensions were matched as substrings.
        { path: "src/ui.icons.ts", type: "blob" },
        { path: "src/data.source.ts", type: "blob" },
        { path: "app/model.classifier.py", type: "blob" },
        { path: "src/parse.sortable.ts", type: "blob" },
        { path: "internal/api.pngenerator.go", type: "blob" },
        // Real matches must still be excluded.
        { path: "assets/logo.png" },
        { path: "build/app.min.js" },
        { path: "src/native.so" },
        { path: "yarn.lock" },
        { path: "pkg/node_modules/dep/index.js" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
      fileTree: [
        "src/ui.icons.ts",
        "src/data.source.ts",
        "app/model.classifier.py",
        "src/parse.sortable.ts",
        "internal/api.pngenerator.go",
      ].join("\n"),
    });
  });

  it("revalidates cached public trees with ETag and reuses a 304 body", async () => {
    let treeRequests = 0;
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/repos/acme/demo")) {
          return jsonResponse({
            default_branch: "main",
            private: false,
            stargazers_count: 42,
          });
        }
        if (url.includes("/git/trees/main?recursive=1")) {
          treeRequests += 1;
          const headers = new Headers(init?.headers);
          if (treeRequests === 2) {
            expect(headers.get("if-none-match")).toBe('"tree-v1"');
            return new Response(null, { status: 304 });
          }
          return new Response(
            JSON.stringify({
              truncated: false,
              tree: [{ path: "src/cached.ts", type: "blob" }],
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                ETag: '"tree-v1"',
              },
            },
          );
        }
        if (url.endsWith("/repos/acme/demo/readme")) {
          return jsonResponse({
            size: 6,
            content: Buffer.from("# Demo").toString("base64"),
            encoding: "base64",
          });
        }
        throw new Error(`Unexpected GitHub URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
      fileTree: "src/cached.ts",
      pathTypes: new Map([["src/cached.ts", "blob"]]),
    });
    await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
      fileTree: "src/cached.ts",
      pathTypes: new Map([["src/cached.ts", "blob"]]),
    });
    expect(treeRequests).toBe(2);
  });

  it("rejects private repository access without caller credentials before reading contents", async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/repos/acme/demo")) {
          return jsonResponse({ default_branch: "main", private: true });
        }
        if (url.includes("/git/trees/main?recursive=1")) {
          expect(new Headers(init?.headers).has("if-none-match")).toBe(false);
          return new Response(
            JSON.stringify({
              truncated: false,
              tree: [{ path: "src/private.ts" }],
            }),
            { status: 200, headers: { ETag: '"private-tree"' } },
          );
        }
        if (url.endsWith("/repos/acme/demo/readme")) {
          return jsonResponse({
            size: 9,
            content: Buffer.from("# Private").toString("base64"),
            encoding: "base64",
          });
        }
        throw new Error(`Unexpected GitHub URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      "A GitHub token is required to analyze a private repository.",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/demo",
      expect.any(Object),
    );
  });

  it("reads private repository contents only with caller credentials", async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/repos/acme/demo")) {
          return jsonResponse({ default_branch: "main", private: true });
        }
        if (url.includes("/git/trees/main?recursive=1")) {
          expect(new Headers(init?.headers).has("if-none-match")).toBe(false);
          return new Response(
            JSON.stringify({
              truncated: false,
              tree: [{ path: "src/private.ts", type: "blob" }],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/repos/acme/demo/readme")) {
          return jsonResponse({
            size: 9,
            content: Buffer.from("# Private").toString("base64"),
            encoding: "base64",
          });
        }
        throw new Error(`Unexpected GitHub URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      getGithubData("acme", "demo", "github_pat_caller"),
    ).resolves.toMatchObject({
      fileTree: "src/private.ts",
      readme: "# Private",
      isPrivate: true,
    });
    expect(getGitHubApiHeaders).toHaveBeenCalledWith({
      githubPat: "github_pat_caller",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports an empty repository when the tree endpoint returns 409", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/empty")) {
        return jsonResponse({ default_branch: "main", private: false });
      }
      if (url.includes("/git/trees/main?recursive=1")) {
        // GitHub's actual response for a zero-commit repository.
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.endsWith("/repos/acme/empty/readme")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      throw new Error(`Unexpected GitHub URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "empty")).rejects.toThrow(
      "Could not fetch repository file tree. Repository might be empty or inaccessible.",
    );
  });

  it("refuses a repository whose source is all over the limits, and logs only counts", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const over = `${"x".repeat(1_000)}.ts`;
    const list = (paths: string[]) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("/git/trees/")
            ? jsonResponse({
                tree: paths.map((path) => ({ path, type: "blob" })),
              })
            : url.endsWith("/readme")
              ? jsonResponse({ message: "Not Found" }, 404)
              : jsonResponse({ default_branch: "main", private: false }),
        ),
      );
    list([over, "README.md", "package.json"]);
    await expect(getGithubData("acme", "over")).rejects.toThrow(
      EMPTY_REPOSITORY_ERROR,
    );
    expect(info.mock.calls).toEqual([
      [
        '{"event":"generate.reading_limits","long_paths":1,"deep_paths":0,"names":0}',
      ],
    ]);
    list([over, "src/main.ts"]);
    const data = await getGithubData("acme", "partly");
    expect([...data.pathTypes.keys()]).toEqual(["src/main.ts"]);
    expect(data.leftOut).toEqual({ longPaths: 1, deepPaths: 0 });
    info.mockRestore();
  });

  it("confirms an empty default branch after a tree 404 using the same credentials", async () => {
    getGitHubApiHeaders.mockResolvedValue({ Authorization: "Bearer caller" });
    const fetchMock = vi.fn(async (input: string, init: RequestInit) => {
      if (input.endsWith("/acme/demo"))
        return jsonResponse({ default_branch: "release/v#2", private: true });
      if (
        input.endsWith("/contents?ref=release%2Fv%232") &&
        new Headers(init.headers).get("Authorization") === "Bearer caller"
      )
        return jsonResponse([]);
      return jsonResponse({ message: "Not Found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo", "caller")).rejects.toThrow(
      EMPTY_REPOSITORY_ERROR,
    );
    expect(getGitHubApiHeaders).toHaveBeenCalledOnce();
  });

  it("honors cancellation while confirming an empty root", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/acme/demo"))
          return jsonResponse({ default_branch: "main" });
        if (url.endsWith("/contents?ref=main")) {
          controller.abort();
          return jsonResponse([]);
        }
        return jsonResponse({}, 404);
      }),
    );
    await expect(
      getGithubData("acme", "demo", undefined, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it.each([
    [200, [{ name: "src" }]],
    [200, {}],
    [404, { message: "Not Found" }],
    [503, []],
  ])(
    "preserves the tree 404 unless an empty root is confirmed (%i, %j)",
    async (status, body) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("/acme/demo"))
            return jsonResponse({ default_branch: "main", private: false });
          if (url.endsWith("/contents?ref=main"))
            return jsonResponse(body, status);
          return jsonResponse({}, 404);
        }),
      );
      await expect(getGithubData("acme", "demo")).rejects.toMatchObject({
        message: "Could not fetch repository file tree.",
        status: 404,
      });
    },
  );

  describe("unavailable repository metadata", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("retries unavailable metadata once with the same credential and deadline", async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
      const fetchMock = createGitHubFetch({
        tree: [{ path: "src/main.ts", type: "blob" }],
      }).mockResolvedValueOnce(jsonResponse({}, 503));
      vi.stubGlobal("fetch", fetchMock);
      getGitHubApiHeaders.mockResolvedValue({ Authorization: "Bearer caller" });

      const result = getGithubData("acme", "demo", "caller");
      await vi.advanceTimersByTimeAsync(499);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(600);
      await expect(result).resolves.toMatchObject({
        fileTree: "src/main.ts",
      });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(fetchMock.mock.calls[1]).toEqual(fetchMock.mock.calls[0]);
      expect(getGitHubApiHeaders).toHaveBeenCalledTimes(1);
      expect(timeoutSpy).toHaveBeenCalledTimes(3);
    });

    it("surfaces a persistent metadata 503 after just one retry", async () => {
      const read = vi.fn(async () => jsonResponse({}, 503));
      vi.stubGlobal("fetch", read);
      const result = expect(
        getGithubData("acme", "demo"),
      ).rejects.toMatchObject({
        status: 503,
        rateLimited: false,
      });
      await vi.advanceTimersByTimeAsync(1100);
      await result;
      expect(read).toHaveBeenCalledTimes(2);
    });

    it.each(["retry-after", "x-ratelimit-remaining"])(
      "does not retry unavailable metadata when GitHub signals a limit via %s",
      async (header) => {
        const read = vi.fn(
          async () =>
            new Response(null, {
              status: 503,
              headers: { [header]: header === "retry-after" ? "30" : "0" },
            }),
        );
        vi.stubGlobal("fetch", read);
        await expect(getGithubData("acme", "demo")).rejects.toMatchObject({
          status: 503,
          rateLimited: true,
        });
        expect(read).toHaveBeenCalledTimes(1);
      },
    );

    it("stops before retrying metadata if the caller cancels during backoff", async () => {
      const controller = new AbortController();
      const read = vi.fn(async () => jsonResponse({}, 503));
      vi.stubGlobal("fetch", read);
      const result = expect(
        getGithubData("acme", "demo", undefined, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      await result;
      expect(read).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the generic retry message for a 409 outside the tree endpoint", async () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ message: "Conflict" }, 409)),
    );

    // The repo metadata request fails first; only the tree endpoint maps 409
    // to the empty-repository message.
    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      "GitHub request failed (409). Please retry.",
    );
    errorSpy.mockRestore();
  });

  it("percent-encodes the default branch in the tree URL", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/demo")) {
        return jsonResponse({
          default_branch: "feat/v#2",
          private: false,
          stargazers_count: 1,
        });
      }
      if (url.includes("/git/trees/feat%2Fv%232?recursive=1")) {
        return jsonResponse({
          truncated: false,
          tree: [{ path: "src/main.ts", type: "blob" }],
        });
      }
      if (url.endsWith("/repos/acme/demo/readme")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      throw new Error(`Unexpected GitHub URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
      defaultBranch: "feat/v#2",
      fileTree: "src/main.ts",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/demo/git/trees/feat%2Fv%232?recursive=1",
      expect.anything(),
    );
  });

  it("keeps the GitHub error body out of the thrown message", async () => {
    const secretBody = JSON.stringify({
      message:
        "API rate limit exceeded for installation ID 12345678 on token ghs_serversecret.",
      documentation_url: "https://docs.github.com/rest/overview",
    });
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(secretBody, { status: 403 })),
    );

    // The message reaches the client and the persisted public audit, so it may
    // carry the status but never the body describing the server's credential.
    await expect(getGithubData("acme", "demo")).rejects.toThrow(
      "GitHub request failed (403). Please retry.",
    );
    const thrown = await getGithubData("acme", "demo").catch(
      (error: Error) => error.message,
    );
    expect(thrown).not.toContain("ghs_serversecret");
    expect(thrown).not.toContain("12345678");
    // The body is still recoverable from the server log.
    expect(errorSpy.mock.calls.flat().join(" ")).toContain("ghs_serversecret");
    errorSpy.mockRestore();
  });
  it.each([401, 403, 404])(
    "recovers public repository access when a saved token returns %s",
    async (status) => {
      getGitHubApiHeaders.mockImplementation(({ githubPat }) => ({
        Authorization: githubPat ? "Bearer caller" : "Bearer server",
      }));
      const publicFetch = createGitHubFetch({
        tree: [{ path: "src/main.ts", type: "blob" }],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input, init) => {
          if (
            new Headers(init?.headers).get("Authorization") === "Bearer caller"
          )
            return jsonResponse({ message: "Not accessible" }, status);
          return publicFetch(input);
        }),
      );
      await expect(
        getGithubData("acme", "demo", "expired-test-token"),
      ).resolves.toMatchObject({ isPrivate: false, fileTree: "src/main.ts" });
    },
  );

  it("never uses server private access to rescue an invalid caller credential", async () => {
    getGitHubApiHeaders.mockImplementation(({ githubPat }) => ({
      Authorization: githubPat ? "Bearer caller" : "Bearer server",
    }));
    const fetchMock = vi.fn(async (_input, init) =>
      new Headers(init?.headers).get("Authorization") === "Bearer caller"
        ? jsonResponse({ message: "Bad credentials" }, 401)
        : jsonResponse({ default_branch: "main", private: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      getGithubData("acme", "secret", "expired-test-token"),
    ).rejects.toThrow("GitHub request failed (401)");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      fetchMock.mock.calls.every(
        ([url]) =>
          !String(url).includes("/git/trees/") &&
          !String(url).endsWith("/readme"),
      ),
    ).toBe(true);
  });

  it("recovers a public tree when a fine-grained token can see metadata but not contents", async () => {
    getGitHubApiHeaders.mockImplementation(({ githubPat }) => ({
      Authorization: githubPat ? "Bearer caller" : "Bearer server",
    }));
    const publicFetch = createGitHubFetch({
      tree: [{ path: "src/main.ts", type: "blob" }],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        if (
          String(input).includes("/git/trees/") &&
          new Headers(init?.headers).get("Authorization") === "Bearer caller"
        )
          return jsonResponse({ message: "Forbidden" }, 403);
        return publicFetch(input);
      }),
    );
    await expect(
      getGithubData("acme", "demo", "restricted-test-token"),
    ).resolves.toMatchObject({ isPrivate: false });
  });

  it("does not retry with server credentials after cancellation", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      return jsonResponse({}, 401);
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      getGithubData("acme", "demo", "caller", controller.signal),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("README from GitHub's file host", () => {
    const readmeText = "# From the file host";
    const blobSha = (text: string) =>
      createHash("sha1")
        .update(`blob ${Buffer.byteLength(text)}\0`)
        .update(text)
        .digest("hex");
    const treeWithReadme = (text: string, path = "README.md") => ({
      truncated: false,
      tree: [
        { path: "src/main.ts", type: "blob" },
        {
          path,
          type: "blob",
          mode: "100644",
          sha: blobSha(text),
          size: Buffer.byteLength(text),
        },
      ],
    });

    it("reads a public README there instead of the API, checked against the tree", async () => {
      const api = createGitHubFetch(treeWithReadme(readmeText));
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (
          url === "https://raw.githubusercontent.com/acme/demo/main/README.md"
        )
          return new Response(readmeText);
        return api(input);
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
        readme: readmeText,
      });
      const urls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(urls.some((url) => url.endsWith("/readme"))).toBe(false);
      expect(urls.filter((url) => url.includes("api.github.com"))).toHaveLength(
        2,
      );
    });

    it("prefers .github/ over the root, like GitHub", async () => {
      const tree = treeWithReadme(readmeText, ".github/README.md");
      tree.tree.push(treeWithReadme("# root").tree[1]!);
      const api = createGitHubFetch(tree);
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/main/.github/README.md"))
          return new Response(readmeText);
        return api(input);
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
        readme: readmeText,
      });
    });

    it("asks the API when the file host serves a different version", async () => {
      const api = createGitHubFetch(treeWithReadme(readmeText));
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith("https://raw.githubusercontent.com/"))
          return new Response("# Changed since the listing");
        return api(input);
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
        readme: "# Demo",
      });
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/readme")),
      ).toBe(true);
    });

    it("never reads a private README from the file host", async () => {
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/repos/acme/demo"))
          return jsonResponse({ default_branch: "main", private: true });
        if (url.includes("/git/trees/main?recursive=1"))
          return jsonResponse(treeWithReadme(readmeText));
        if (url.endsWith("/repos/acme/demo/readme"))
          return jsonResponse({
            content: Buffer.from("# Private").toString("base64"),
            encoding: "base64",
          });
        throw new Error(`Unexpected URL: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        getGithubData("acme", "demo", "caller-token"),
      ).resolves.toMatchObject({ readme: "# Private" });
    });
  });

  describe("a throttled server credential", () => {
    const throttled = () =>
      jsonResponse({ message: "API rate limit exceeded" }, 403);
    const withRateLimitHeaders = (response: Response) => {
      response.headers.set("x-ratelimit-remaining", "0");
      return response;
    };

    it("retries once on another credential", async () => {
      hasUnthrottledGitHubCredential.mockReturnValue(true);
      const api = createGitHubFetch({
        tree: [{ path: "src/main.ts", type: "blob" }],
      });
      let refused = false;
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        if (!refused) {
          refused = true;
          return withRateLimitHeaders(throttled());
        }
        return api(input);
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(getGithubData("acme", "demo")).resolves.toMatchObject({
        fileTree: "src/main.ts",
      });
      expect(getGitHubApiHeaders).toHaveBeenCalledTimes(2);
    });

    it("reports the limit when no other credential is free", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => withRateLimitHeaders(throttled())),
      );
      await expect(getGithubData("acme", "demo")).rejects.toMatchObject({
        rateLimited: true,
      });
      expect(getGitHubApiHeaders).toHaveBeenCalledTimes(1);
    });

    it("never swaps out a visitor's own token", async () => {
      hasUnthrottledGitHubCredential.mockReturnValue(true);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => withRateLimitHeaders(throttled())),
      );
      await expect(
        getGithubData("acme", "demo", "caller-token"),
      ).rejects.toMatchObject({ rateLimited: true });
      // The visitor's read, then the public read the stale-token rescue makes.
      expect(getGitHubApiHeaders).toHaveBeenCalledTimes(2);
    });
  });
});
