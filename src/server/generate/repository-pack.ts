import { inflateSync } from "node:zlib";

// A very large repository's archive takes 7 to 11 seconds to arrive, in
// alphabetical order, so a diagram of VS Code was drawn from its extensions.
// Git itself can ask for exactly the files wanted, by the hashes the tree
// listing gives, in one request: 700 files of any repository in 1.5 to 2.5 s.
// https://git-scm.com/docs/protocol-v2 and https://git-scm.com/docs/pack-format

const GIT_HOST = "https://github.com";
const SHA = /^[0-9a-f]{40}$/;
// Compressed, about a third of what the files hold.
const MAX_PACK_BYTES = 12_000_000;
const MAX_DELTA_DEPTH = 60;
const BLOB = 3;
const OFFSET_DELTA = 6;
const HASH_DELTA = 7;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function line(text: string): string {
  return `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
}

/** Joins what a response's side band 1 carries; null when it is no pack. */
async function readPack(
  body: ReadableStream<Uint8Array>,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > MAX_PACK_BYTES) return null;
      chunks.push(next.value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  const all = new Uint8Array(size);
  let filled = 0;
  for (const chunk of chunks.splice(0)) {
    all.set(chunk, filled);
    filled += chunk.length;
  }
  // The lines are shorter than what they came from, so they fit in place.
  let end = 0;
  let isPack = false;
  for (let at = 0; at + 4 <= size;) {
    const length = parseInt(decoder.decode(all.subarray(at, at + 4)), 16);
    if (!Number.isInteger(length)) return null;
    if (length < 4) {
      at += 4;
      continue;
    }
    if (at + length > size) return null;
    if (!isPack)
      isPack =
        decoder.decode(all.subarray(at + 4, at + length)) === "packfile\n";
    else if (all[at + 4] === 1) {
      all.copyWithin(end, at + 5, at + length);
      end += length - 5;
    } else if (all[at + 4] === 3) return null;
    at += length;
  }
  return isPack ? all.subarray(0, end) : null;
}

interface PackedObject {
  type: number;
  data: Uint8Array;
  /** What a delta is against: a place in the pack or a hash. */
  base?: number | string;
}

/** Applies git's copy and insert instructions. Throws on ones out of bounds. */
function applyDelta(base: Uint8Array, delta: Uint8Array): Uint8Array {
  let at = 0;
  const size = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = delta[at++]!;
      value += (byte & 127) * 2 ** shift;
      if (!(byte & 128) || shift > 42) return value;
    }
  };
  if (size() !== base.length) throw new Error("A delta has another base.");
  const length = size();
  if (length > MAX_PACK_BYTES) throw new Error("A delta is too large.");
  const out = new Uint8Array(length);
  let filled = 0;
  while (at < delta.length) {
    const code = delta[at++]!;
    let from: Uint8Array;
    if (code & 128) {
      let offset = 0;
      let count = 0;
      for (let i = 0; i < 4; i++)
        if (code & (1 << i)) offset += delta[at++]! * 2 ** (8 * i);
      for (let i = 0; i < 3; i++)
        if (code & (16 << i)) count += delta[at++]! * 2 ** (8 * i);
      count ||= 0x10000;
      if (offset + count > base.length) throw new Error("A delta overruns.");
      from = base.subarray(offset, offset + count);
    } else {
      from = delta.subarray(at, at + code);
      at += code;
      if (!code || from.length < code) throw new Error("A delta is cut off.");
    }
    out.set(from, filled);
    filled += from.length;
  }
  if (filled !== length) throw new Error("A delta is incomplete.");
  return out;
}

/**
 * Hands every wanted file in the pack to `onFile`, by its hash. A pack may hold
 * a file as its difference from another one in it.
 */
export function unpackFiles(
  pack: Uint8Array,
  hashOf: (blob: Uint8Array) => string,
  onFile: (hash: string, content: Uint8Array) => void,
  maxFileBytes: number,
): void {
  if (decoder.decode(pack.subarray(0, 4)) !== "PACK")
    throw new Error("Not a pack.");
  const count = new DataView(pack.buffer, pack.byteOffset).getUint32(8);
  const objects = new Map<number, PackedObject>();
  let at = 12;
  for (let index = 0; index < count; index++) {
    const start = at;
    let byte = pack[at++]!;
    const type = (byte >> 4) & 7;
    let size = byte & 15;
    for (let shift = 4; byte & 128; shift += 7) {
      byte = pack[at++]!;
      size += (byte & 127) * 2 ** shift;
    }
    let base: number | string | undefined;
    if (type === OFFSET_DELTA) {
      byte = pack[at++]!;
      let back = byte & 127;
      while (byte & 128) {
        byte = pack[at++]!;
        back = (back + 1) * 128 + (byte & 127);
      }
      base = start - back;
    } else if (type === HASH_DELTA) {
      base = Buffer.from(pack.subarray(at, at + 20)).toString("hex");
      at += 20;
    }
    if (size > maxFileBytes || at >= pack.length)
      throw new Error("A packed file is too large or cut off.");
    // Only as much as deflate can need for this size: nothing else says where
    // one object ends and the next begins.
    const { buffer, engine } = inflateSync(
      pack.subarray(at, at + size + Math.ceil(size / 100) + 64),
      { info: true, maxOutputLength: Math.max(1, size) },
    ) as unknown as { buffer: Uint8Array; engine: { bytesWritten: number } };
    if (buffer.length !== size) throw new Error("A packed file is cut off.");
    at += engine.bytesWritten;
    objects.set(start, { type, data: buffer, base });
  }
  const starts = new Map<string, number>();
  const resolved = new Map<number, Uint8Array | null>();
  const contentOf = (start: number, depth = 0): Uint8Array | null => {
    const known = resolved.get(start);
    if (known !== undefined) return known;
    const object = objects.get(start);
    if (!object || depth > MAX_DELTA_DEPTH) return null;
    const from =
      typeof object.base === "string" ? starts.get(object.base) : object.base;
    const base =
      object.base === undefined
        ? undefined
        : from === undefined
          ? null
          : contentOf(from, depth + 1);
    const content =
      base === undefined
        ? object.type === BLOB
          ? object.data
          : null
        : base && applyDelta(base, object.data);
    if (!content) return null;
    const hash = hashOf(content);
    starts.set(hash, start);
    resolved.set(start, content);
    object.data = content;
    onFile(hash, content);
    return content;
  };
  // A base named by its hash may come after what is built on it.
  for (let left = objects.size, before = -1; left !== before;) {
    before = left;
    left = 0;
    for (const start of objects.keys()) if (!contentOf(start)) left++;
  }
}

/**
 * The files with these hashes, read in one request without credentials, so only
 * a public repository answers. Null when GitHub refuses or sends something else.
 */
export async function readPackedFiles(params: {
  username: string;
  repo: string;
  hashes: readonly string[];
  hashOf: (blob: Uint8Array) => string;
  maxFileBytes: number;
  signal: AbortSignal;
}): Promise<Map<string, Uint8Array> | null> {
  const hashes = new Set(params.hashes.filter((hash) => SHA.test(hash)));
  if (!hashes.size) return null;
  const name = `${encodeURIComponent(params.username)}/${encodeURIComponent(params.repo)}`;
  try {
    const response = await fetch(`${GIT_HOST}/${name}.git/git-upload-pack`, {
      method: "POST",
      signal: params.signal,
      cache: "no-store",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-git-upload-pack-request",
        Accept: "application/x-git-upload-pack-result",
        "Git-Protocol": "version=2",
        "User-Agent": "git/gitdiagram",
      },
      body: encoder.encode(
        [
          line("command=fetch\n"),
          line("agent=git/gitdiagram\n"),
          line("object-format=sha1"),
          "0001",
          line("no-progress\n"),
          line("ofs-delta\n"),
          ...[...hashes].map((hash) => line(`want ${hash}\n`)),
          line("done\n"),
          "0000",
        ].join(""),
      ),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const pack = await readPack(response.body);
    if (!pack) return null;
    const files = new Map<string, Uint8Array>();
    unpackFiles(
      pack,
      params.hashOf,
      (hash, content) => {
        if (hashes.has(hash)) files.set(hash, content);
      },
      params.maxFileBytes,
    );
    return files;
  } catch {
    params.signal.throwIfAborted();
    return null;
  }
}
