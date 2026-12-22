import { describe, expect, it, vi } from "vitest";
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
    commit: () => null,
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
