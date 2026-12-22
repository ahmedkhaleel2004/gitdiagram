import { afterEach, describe, expect, it, vi } from "vitest";
import type { GithubData } from "./github";
import { readRepositoryEvidence } from "./repository-evidence";
import { readSourceFiles } from "./source-read";

vi.mock("./source-read", () => ({
  readSourceFiles: vi.fn(async () => new Map()),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(readSourceFiles).mockClear();
});

const encode = (text: string) => new TextEncoder().encode(text);
function repository(
  files: Record<string, string>,
  archive?: { done: Promise<boolean>; files?: Record<string, string> },
): GithubData {
  const paths = Object.keys(files);
  return {
    defaultBranch: "main",
    fileTree: paths.join("\n"),
    readme: files["README.md"] ?? "",
    description: "A shop",
    isPrivate: false,
    stargazerCount: 0,
    pathTypes: new Map(paths.map((path) => [path, "blob"])),
    sourceBlobs: new Map(
      paths.map((path) => [
        path,
        { sha: "a".repeat(40), size: files[path]!.length },
      ]),
    ),
    ...(archive
      ? {
          archive: {
            done: archive.done,
            entries: [],
            files: new Map(
              Object.entries(archive.files ?? files).map(([path, text]) => [
                path,
                encode(text),
              ]),
            ),
            commit: () => null,
            stop: vi.fn(),
          },
        }
      : {}),
  };
}
const read = (githubData: GithubData) =>
  readRepositoryEvidence({ username: "o", repo: "shop", githubData });
const many = Object.fromEntries(
  Array.from({ length: 30 }, (_, i) => [
    `src/part${i}.ts`,
    `import { run${i + 1} } from "./part${i + 1}";\nexport const run${i} = () => run${i + 1}();`,
  ]),
);

describe("what a diagram is drawn from", () => {
  it("is every file of the archive, with nothing read one by one", async () => {
    const evidence = await read(
      repository(many, { done: Promise.resolve(true) }),
    );
    expect(evidence.readPaths).toHaveLength(30);
    expect(readSourceFiles).not.toHaveBeenCalled();
    expect(evidence.prompt).toMatch(
      /^<repository>\nshop: A shop\n<\/repository>\n<readme>/,
    );
    expect(evidence.prompt).toContain("(run2)");
    // A large repository has room for who uses whom, not for code.
    expect(evidence.prompt).not.toContain("<code>");
    expect(evidence.isSmall).toBe(false);
  });

  it("takes what a slow archive brought and reads the rest", async () => {
    vi.useFakeTimers();
    const some = Object.fromEntries(Object.entries(many).slice(0, 20));
    const data = repository(many, {
      done: new Promise(() => undefined),
      files: some,
    });
    const reading = read(data);
    await vi.advanceTimersByTimeAsync(1_300);
    const evidence = await reading;
    expect(data.archive!.stop).toHaveBeenCalled();
    const { paths } = vi.mocked(readSourceFiles).mock.lastCall![0];
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.some((path) => path in some)).toBe(false);
    expect(evidence.readPaths).toHaveLength(20);
    expect(evidence.unavailableCount).toBe(paths.length);
  });

  it("leaves out bytes of another version, and what is not text", async () => {
    const files = { ...many, "src/bad.ts": "\0binary" };
    const evidence = await read(
      repository(files, {
        done: Promise.resolve(true),
        files: {
          ...files,
          "src/part0.ts": "changed since the tree was listed",
        },
      }),
    );
    expect(evidence.readPaths).not.toContain("src/part0.ts");
    expect(evidence.readPaths).not.toContain("src/bad.ts");
    expect(evidence.readPaths).toHaveLength(29);
  });

  it("shows the code of a small repository", async () => {
    const files = { "main.py": "print('hello')\n", "README.md": "# Hello" };
    const evidence = await read(
      repository(files, { done: Promise.resolve(true) }),
    );
    expect(evidence.isSmall).toBe(true);
    expect(evidence.prompt).toContain("<code>\nFILE main.py\nprint('hello')");
  });

  it("maps the README when there is nothing else", async () => {
    const evidence = await read(repository({ "README.md": "# Links" }));
    expect(evidence.map.entries).toEqual(["README.md"]);
  });
});
