import { beforeEach, describe, expect, it, vi } from "vitest";

const { getGithubData, readRepositoryFiles } = vi.hoisted(() => ({
  getGithubData: vi.fn(),
  readRepositoryFiles: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("~/server/generate/github", () => ({ getGithubData }));
vi.mock("~/server/generate/repository-files", () => ({ readRepositoryFiles }));

import { NoWalkthrough, readWalkthroughSource } from "./source";

const commit = "a".repeat(40);
const paths = Array.from({ length: 12 }, (_, index) => `src/file${index}.ts`);
const github = (changes = {}) => ({
  defaultBranch: "main",
  fileTree: paths.join("\n"),
  readme: "# Demo",
  isPrivate: false,
  stargazerCount: 1,
  pathTypes: new Map(paths.map((path) => [path, "blob"])),
  sourceBlobs: new Map(paths.map((path) => [path, { sha: "", size: 40 }])),
  ...changes,
});
const fetched = vi.fn<(url: string) => Response>();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", async (url: string) => fetched(url));
  fetched.mockImplementation((url) =>
    url.startsWith("https://api.github.com/")
      ? new Response(commit)
      : new Response("export function late() {}"),
  );
  readRepositoryFiles.mockResolvedValue({
    texts: new Map(
      paths.slice(0, 6).map((path) => [path, "export function run() {}\n"]),
    ),
    unavailableCount: 0,
  });
});

describe("readWalkthroughSource", () => {
  it("refuses a private repository before any of its files is read", async () => {
    getGithubData.mockResolvedValue(github({ isPrivate: true }));
    await expect(readWalkthroughSource("acme", "demo")).rejects.toThrow(
      NoWalkthrough,
    );
    expect(readRepositoryFiles).not.toHaveBeenCalled();
    // And no token is ever handed on.
    expect(getGithubData.mock.calls[0]?.[2]).toBeUndefined();
  });

  it("leaves a repository with hardly any code", async () => {
    getGithubData.mockResolvedValue(
      github({ pathTypes: new Map([["README.md", "blob"]]) }),
    );
    await expect(readWalkthroughSource("acme", "demo")).rejects.toThrow(
      "hardly any code",
    );
  });

  it("lists every file that was read, and reads more at the same commit", async () => {
    getGithubData.mockResolvedValue(github());
    const source = await readWalkthroughSource("acme", "demo");
    expect([...source.ranked].sort()).toEqual(paths.slice(0, 6));
    expect(source.folders).toEqual(["src/ (12)"]);
    await source.readMore(["src/file9.ts", "src/file1.ts", "../secret.ts"]);
    expect(source.texts.get("src/file9.ts")).toContain("late");
    expect(
      fetched.mock.calls
        .map(([url]) => url)
        .filter((url) => url.includes("raw.")),
    ).toEqual([
      `https://raw.githubusercontent.com/acme/demo/${commit}/src/file9.ts`,
    ]);
  });

  it("does not link lines of a commit it did not read", async () => {
    getGithubData.mockResolvedValue(github());
    fetched
      .mockReturnValueOnce(new Response(commit))
      .mockReturnValueOnce(new Response("b".repeat(40)));
    await expect(readWalkthroughSource("acme", "demo")).rejects.toThrow(
      "changed while it was read",
    );
  });
});
