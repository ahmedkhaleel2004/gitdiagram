import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startRepositoryArchive } from "./repository-archive";

afterEach(() => vi.unstubAllGlobals());

type Entry = { name: string; type?: string; body?: string };

/** A tar as `git archive` writes it. */
function tar(entries: Entry[]): Buffer {
  const blocks = entries.flatMap(({ name, type = "0", body = "" }) => {
    const header = Buffer.alloc(512);
    header.write(name.slice(0, 100), 0);
    const bytes = Buffer.from(body);
    header.write(bytes.length.toString(8).padStart(11, "0"), 124);
    header.write(type, 156);
    const padded = Buffer.alloc(Math.ceil(bytes.length / 512) * 512);
    bytes.copy(padded);
    return [header, padded];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

const longPath = `repo-abc/src/${"deep/".repeat(30)}ünicode.ts`;
const pax = (path: string) => {
  const field = ` path=${path}\n`;
  let length = Buffer.byteLength(field) + 1;
  while (String(length).length + Buffer.byteLength(field) !== length) length++;
  return `${length}${field}`;
};
const archive = tar([
  { name: "pax_global_header", type: "g", body: "52 comment=abc\n" },
  { name: "repo-abc/", type: "5" },
  { name: "repo-abc/src/", type: "5" },
  { name: "repo-abc/src/main.ts", body: "export const main = 1;" },
  { name: "repo-abc/src/huge.bin", body: "x".repeat(3_000) },
  { name: "repo-abc/link.ts", type: "2" },
  { name: "ignored", type: "x", body: pax(longPath) },
  { name: "repo-abc/truncated-name", body: "deep" },
]);
const start = (headers?: HeadersInit) =>
  startRepositoryArchive({
    username: "owner",
    repo: "repo",
    headers,
    worthOf: (path) => Number(path.endsWith(".ts")),
  });

describe("a repository's archive", () => {
  it("leaves out and counts paths over the limits, and stops at a listing over its own", async () => {
    const serve = (entries: Entry[]) =>
      vi.stubGlobal(
        "fetch",
        async () => new Response(new Uint8Array(gzipSync(tar(entries)))),
      );
    const named = (path: string): Entry[] => [
      { name: "ignored", type: "x", body: pax(`repo-abc/${path}`) },
      { name: "repo-abc/truncated", body: "code" },
    ];
    serve([
      ...named(`${"x".repeat(1_000)}.ts`),
      ...named(`${"a/".repeat(50)}deep.ts`),
      ...named(`${"a/".repeat(49)}kept.ts`),
    ]);
    const some = start();
    expect(await some.done).toBe(true);
    expect(some.entries.map(({ path }) => path)).toEqual([
      `${"a/".repeat(49)}kept.ts`,
    ]);
    expect(some.leftOut).toEqual({ longPaths: 1, deepPaths: 1 });
    serve(Array.from({ length: 180 }, () => named("x".repeat(60_000))).flat());
    expect(await start().done).toBe(false);
  });

  it("keeps the most valuable files that fit, whatever order they come in", async () => {
    const entries = Array.from({ length: 1_000 }, (_, index) => ({
      name: `repo-abc/${(index * 7) % 1_000}.ts`,
      body: "x".repeat(10_000),
    }));
    vi.stubGlobal(
      "fetch",
      async () => new Response(new Uint8Array(gzipSync(tar(entries)))),
    );
    const result = startRepositoryArchive({
      username: "owner",
      repo: "repo",
      worthOf: (path) => 1 + parseInt(path),
    });
    expect(await result.done).toBe(true);
    const kept = [...result.files.keys()].map((path) => parseInt(path));
    expect(kept.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 800 }, (_, index) => 200 + index),
    );
  });

  it("lists everything and keeps the wanted files, asking without credentials", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(new Uint8Array(gzipSync(archive))),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = start();
    expect(await result.done).toBe(true);
    expect(result.entries).toEqual([
      { path: "src", type: "tree", size: 0 },
      { path: "src/main.ts", type: "blob", size: 22 },
      { path: "src/huge.bin", type: "blob", size: 3_000 },
      { path: longPath.slice("repo-abc/".length), type: "blob", size: 4 },
    ]);
    const texts = [...result.files].map(([path, bytes]) => [
      path,
      Buffer.from(bytes).toString(),
    ]);
    expect(texts).toEqual([
      ["src/main.ts", "export const main = 1;"],
      [longPath.slice("repo-abc/".length), "deep"],
    ]);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://codeload.github.com/owner/repo/tar.gz/HEAD");
    expect(init.headers).toBeUndefined();
    expect(init.redirect).toBe("manual");
  });

  it("keeps what arrived before a download broke off", async () => {
    const packed = gzipSync(archive.subarray(0, 512 * 6));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array(packed))),
    );
    const result = start();
    expect(await result.done).toBe(false);
    expect(result.files.has("src/main.ts")).toBe(true);
  });

  it("keeps the most valuable files of a large repository, not the first", async () => {
    const body = "x".repeat(3_000_000);
    const large = tar([
      { name: "repo-abc/docs/a.md", body },
      { name: "repo-abc/docs/b.md", body },
      { name: "repo-abc/docs/c.md", body },
      { name: "repo-abc/src/app.py", body },
      { name: "repo-abc/src/main.py", body },
      { name: "repo-abc/tools/z.md", body },
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array(gzipSync(large)))),
    );
    const result = startRepositoryArchive({
      username: "owner",
      repo: "repo",
      worthOf: (path) => (path.endsWith(".py") ? 2 : 1),
    });
    expect(await result.done).toBe(true);
    expect([...result.files.keys()]).toEqual(["src/app.py", "src/main.py"]);
    expect(result.entries).toHaveLength(6);
  });

  it("reads the commit it holds, and another one when asked", async () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const fetchMock = vi.fn(
      async (_url: string) =>
        new Response(
          new Uint8Array(
            gzipSync(
              tar([
                {
                  name: "pax_global_header",
                  type: "g",
                  body: `52 comment=${commit}\n`,
                },
                { name: "repo-abc/src/main.ts", body: "" },
              ]),
            ),
          ),
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = startRepositoryArchive({
      username: "owner",
      repo: "repo",
      ref: "refs/pull/7/head",
      worthOf: () => 1,
    });
    expect(await result.done).toBe(true);
    expect(result.commit()).toBe(commit);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://codeload.github.com/owner/repo/tar.gz/refs/pull/7/head",
    );
  });

  it("says a missing, private or broken archive did not arrive", async () => {
    for (const response of [
      new Response(null, { status: 404 }),
      new Response("not gzip"),
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      expect(await start().done).toBe(false);
    }
  });

  it("asks for a private one with the caller's token, and never sends it on", async () => {
    const fetchMock = vi.fn(async (url: string, _init: RequestInit) =>
      url.startsWith("https://api.github.com/")
        ? new Response(null, {
            status: 302,
            headers: {
              location:
                "https://codeload.github.com/owner/repo/legacy.tar.gz/refs/heads/main?token=short",
            },
          })
        : new Response(new Uint8Array(gzipSync(archive))),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await start({ Authorization: "Bearer visitor" }).done).toBe(true);
    expect(fetchMock.mock.calls[0]![1].headers).toEqual({
      Authorization: "Bearer visitor",
    });
    expect(fetchMock.mock.calls[1]![1].headers).toBeUndefined();
  });

  it("follows a private archive nowhere but GitHub", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://example.com/x" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await start({ Authorization: "Bearer visitor" }).done).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
