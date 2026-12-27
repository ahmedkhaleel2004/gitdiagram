import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GithubData } from "./github";
import { readRepositoryFiles } from "./repository-files";
import { readPackedFiles, unpackFiles } from "./repository-pack";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const hashOf = (bytes: Uint8Array) =>
  createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

function header(type: number, size: number): Uint8Array {
  const bytes = [(type << 4) | (size & 15)];
  for (let left = size >> 4; left; left >>= 7) {
    bytes[bytes.length - 1]! |= 128;
    bytes.push(left & 127);
  }
  return Uint8Array.from(bytes);
}

/** A pack as git writes it: each object is a header, a base for a delta, and deflate. */
function pack(
  objects: Array<{ type: number; data: Uint8Array; base?: Uint8Array }>,
): Buffer {
  const start = Buffer.alloc(12);
  start.write("PACK");
  start.writeUInt32BE(2, 4);
  start.writeUInt32BE(objects.length, 8);
  return Buffer.concat([
    start,
    ...objects.flatMap(({ type, data, base }) => [
      header(type, data.length),
      base ?? new Uint8Array(0),
      deflateSync(data),
    ]),
    Buffer.alloc(20),
  ]);
}
const HELLO = encode("hello world, hello again");
// Copy 12 bytes from the start of the base, then insert "you".
const DELTA = Uint8Array.from([24, 15, 0x90, 12, 3, ...encode("you")]);

function unpacked(data: Uint8Array, limit = 1_000) {
  const files = new Map<string, string>();
  unpackFiles(
    data,
    hashOf,
    (hash, content) => files.set(hash, decode(content)),
    limit,
  );
  return files;
}

describe("files out of a git pack", () => {
  it("come whole, or as a difference from another one, in any order", () => {
    const hash = Buffer.from(hashOf(HELLO), "hex");
    const files = unpacked(
      pack([
        { type: 7, data: DELTA, base: hash },
        { type: 3, data: HELLO },
        { type: 1, data: encode("a commit, not a file") },
      ]),
    );
    expect([...files.values()].sort()).toEqual([
      "hello world, hello again",
      "hello world,you",
    ]);
    expect(files.has(hashOf(encode("hello world,you")))).toBe(true);
  });

  it("find a base by how far back it is", () => {
    const back = header(3, HELLO.length).length + deflateSync(HELLO).length;
    const files = unpacked(
      pack([
        { type: 3, data: HELLO },
        { type: 6, data: DELTA, base: Uint8Array.from([back]) },
      ]),
    );
    expect([...files.values()]).toContain("hello world,you");
  });

  it("refuse one that is cut off, too large or lies about itself", () => {
    const whole = pack([{ type: 3, data: HELLO }]);
    expect(() => unpacked(whole.subarray(0, 20))).toThrow();
    expect(() => unpacked(whole, 10)).toThrow();
    expect(() => unpacked(encode("ERR not found"))).toThrow();
    // A copy from beyond the end of the base.
    const overrun = Uint8Array.from([24, 50, 0x91, 20, 50]);
    expect(() =>
      unpacked(
        pack([
          { type: 3, data: HELLO },
          { type: 7, data: overrun, base: Buffer.from(hashOf(HELLO), "hex") },
        ]),
      ),
    ).toThrow();
  });
});

describe("asking GitHub for chosen files", () => {
  afterEach(() => vi.unstubAllGlobals());
  const line = (data: Uint8Array) =>
    Buffer.concat([
      encode((data.length + 4).toString(16).padStart(4, "0")),
      data,
    ]);
  const ask = (hashes: string[]) =>
    readPackedFiles({
      username: "o",
      repo: "r",
      hashes,
      hashOf,
      maxFileBytes: 1_000,
      signal: new AbortController().signal,
    });

  it("reads the pack between its other messages, without credentials", async () => {
    const data = pack([{ type: 3, data: HELLO }]);
    const fetch = vi.fn(
      async () =>
        new Response(
          Buffer.concat([
            line(encode("packfile\n")),
            line(Buffer.concat([Uint8Array.of(2), encode("Counting")])),
            line(Buffer.concat([Uint8Array.of(1), data.subarray(0, 30)])),
            line(Buffer.concat([Uint8Array.of(1), data.subarray(30)])),
            encode("0000"),
          ]),
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const files = await ask([hashOf(HELLO), "not a hash\nwant other"]);
    expect([...files!.values()].map(decode)).toEqual([decode(HELLO)]);
    const [url, init] = fetch.mock.lastCall as unknown as [string, RequestInit];
    expect(url).toBe("https://github.com/o/r.git/git-upload-pack");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    const body = decode(init.body as Uint8Array);
    expect(body.match(/want /g)).toHaveLength(1);
  });

  it("brings a large notebook and the files beside it", async () => {
    const notebook = JSON.stringify({
      cells: [
        {
          cell_type: "code",
          source: ["train()"],
          outputs: [{ data: { "image/png": "A".repeat(600_000) } }],
        },
      ],
    });
    const files = [
      ["analysis.ipynb", encode(notebook)],
      ["model.py", encode("def train(): pass")],
    ] as const;
    const data = pack(files.map(([, content]) => ({ type: 3, data: content })));
    const pieces = Array.from(
      { length: Math.ceil(data.length / 60_000) },
      (_, i) =>
        line(
          Buffer.concat([
            Uint8Array.of(1),
            data.subarray(i * 60_000, (i + 1) * 60_000),
          ]),
        ),
    );
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/git-upload-pack")
        ? new Response(
            Buffer.concat([
              line(encode("packfile\n")),
              ...pieces,
              encode("0000"),
            ]),
          )
        : new Response(null, { status: 404 }),
    );
    const githubData: GithubData = {
      defaultBranch: "main",
      fileTree: files.map(([path]) => path).join("\n"),
      readme: "",
      isPrivate: false,
      stargazerCount: 0,
      pathTypes: new Map(files.map(([path]) => [path, "blob"])),
      sourceBlobs: new Map(
        files.map(([path, content]) => [
          path,
          { sha: hashOf(content), size: content.length },
        ]),
      ),
      archive: {
        startedAt: Date.now(),
        done: new Promise(() => undefined),
        entries: [],
        files: new Map(),
        leftOut: { longPaths: 0, deepPaths: 0 },
        commit: () => null,
        stop: () => undefined,
      },
    };
    const { texts } = await readRepositoryFiles({
      username: "o",
      repo: "r",
      githubData,
      byName: files.map(([path]) => path),
      isSource: () => true,
    });
    expect(texts.get("model.py")).toBe("def train(): pass");
    expect(texts.get("analysis.ipynb")).toContain("train()");
  });

  it("comes to nothing when GitHub refuses or answers something else", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    expect(await ask([hashOf(HELLO)])).toBeNull();
    vi.stubGlobal("fetch", async () => new Response("<html>"));
    expect(await ask([hashOf(HELLO)])).toBeNull();
    expect(await ask([])).toBeNull();
  });
});
