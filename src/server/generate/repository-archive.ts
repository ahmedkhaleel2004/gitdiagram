import type { RepositoryPathType } from "./github";
import { isWithinLimits, type LeftOut } from "./repository-shape";

// GitHub packs a whole repository into one download, usually in a tenth of a
// second, where reading 28 of its files one by one took a second and a half.
// It is unpacked as it arrives and never touches a disk.

const PUBLIC_HOST = "https://codeload.github.com";
const BLOCK = 512;
const LISTED = /^[05]$/;
// What is kept in memory: a diagram run shares 128 MB with others.
const MAX_KEPT_BYTES = 8_000_000;
const MAX_ENTRIES = 100_000;
const MAX_NAME_BYTES = 64_000;
// All paths together. The largest of 18 has 6.3 million in 100,000 entries; past
// this GitHub's own listing is used, which it cuts at 7 MB.
const MAX_LISTED_CHARACTERS = 10_000_000;

interface ArchiveEntry {
  path: string;
  type: RepositoryPathType;
  size: number;
}

export interface RepositoryArchive {
  /** True once everything has arrived, false when it broke off. */
  done: Promise<boolean>;
  startedAt: number;
  /** What has arrived so far, in the repository's own order. */
  entries: ArchiveEntry[];
  files: Map<string, Uint8Array>;
  /** Entries over a limit, which are not listed. */
  leftOut: LeftOut;
  /** The commit it holds, which GitHub writes at its start. */
  commit: () => string | null;
  stop: () => void;
}

/** Hands out exact amounts of a stream's bytes. */
class ByteReader {
  private chunk: Uint8Array = new Uint8Array(0);
  private at = 0;

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {}

  private async fill(): Promise<boolean> {
    while (this.at === this.chunk.length) {
      const next = await this.reader.read();
      if (next.done) return false;
      this.chunk = next.value;
      this.at = 0;
    }
    return true;
  }

  async take(length: number): Promise<Uint8Array | null> {
    const bytes = new Uint8Array(length);
    for (let filled = 0; filled < length;) {
      if (!(await this.fill())) return null;
      const part = this.chunk.subarray(this.at, this.at + length - filled);
      bytes.set(part, filled);
      filled += part.length;
      this.at += part.length;
    }
    return bytes;
  }

  async skip(length: number): Promise<boolean> {
    for (let left = length; left > 0;) {
      if (!(await this.fill())) return false;
      const part = Math.min(left, this.chunk.length - this.at);
      this.at += part;
      left -= part;
    }
    return true;
  }
}

const decoder = new TextDecoder();
const MAX_RUN = 512;

/** How much a file is worth keeping; 0 leaves it out. */
export type ArchiveWorth = (path: string, size: number) => number;

/**
 * The most valuable files that fit. They arrive in alphabetical order, so
 * keeping the first ones kept FastAPI's `docs/` and none of `fastapi/`.
 */
class KeptFiles {
  /** The least valuable first, in runs short enough to insert into. */
  private readonly runs: Array<{
    files: Array<{ path: string; worth: number }>;
    bytes: number;
  }> = [];
  private bytes = 0;

  constructor(private readonly files: Map<string, Uint8Array>) {}

  /** Makes room for a file, or says it is worth less than what is here. */
  admits(size: number, worth: number): boolean {
    if (worth <= 0) return false;
    let free = MAX_KEPT_BYTES - this.bytes;
    if (free >= size) return true;
    // Whole runs first: they know their size.
    let whole = 0;
    for (let run = this.runs[0]; run; run = this.runs[++whole]) {
      if (free + run.bytes >= size || run.files.at(-1)!.worth >= worth) break;
      free += run.bytes;
    }
    const partly = this.runs[whole];
    let leaving = 0;
    while (free < size) {
      const next = partly?.files[leaving];
      if (!next || next.worth >= worth) return false;
      free += this.files.get(next.path)!.length;
      leaving++;
    }
    const left = this.runs.splice(0, whole).flatMap(({ files }) => files);
    if (partly) left.push(...partly.files.splice(0, leaving));
    for (const { path } of left) {
      const { length } = this.files.get(path)!;
      this.bytes -= length;
      this.files.delete(path);
    }
    if (partly) {
      partly.bytes = partly.files.reduce(
        (sum, { path }) => sum + this.files.get(path)!.length,
        0,
      );
      if (!partly.files.length) this.runs.shift();
    }
    return true;
  }

  add(path: string, content: Uint8Array, worth: number): void {
    const after = this.runs.findIndex(
      ({ files }) => files.at(-1)!.worth > worth,
    );
    const at = after < 0 ? this.runs.length - 1 : after;
    const run = this.runs[at] ?? { files: [], bytes: 0 };
    if (!this.runs.length) this.runs.push(run);
    let low = 0;
    let high = run.files.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (run.files[middle]!.worth <= worth) low = middle + 1;
      else high = middle;
    }
    run.files.splice(low, 0, { path, worth });
    run.bytes += content.length;
    this.files.set(path, content);
    this.bytes += content.length;
    if (run.files.length <= MAX_RUN) return;
    const files = run.files.splice(MAX_RUN / 2);
    const bytes = files.reduce(
      (sum, file) => sum + this.files.get(file.path)!.length,
      0,
    );
    run.bytes -= bytes;
    this.runs.splice(at + 1, 0, { files, bytes });
  }
}

function field(block: Uint8Array, start: number, length: number): string {
  const end = block.indexOf(0, start);
  return decoder.decode(
    block.subarray(
      start,
      end === -1 || end > start + length ? start + length : end,
    ),
  );
}

/** Unpacks a tar stream. Returns false when it ends early or makes no sense. */
async function unpackTar(
  stream: ReadableStream<Uint8Array>,
  into: Pick<RepositoryArchive, "entries" | "files" | "leftOut"> & {
    onCommit: (commit: string) => void;
  },
  worthOf: ArchiveWorth,
): Promise<boolean> {
  const reader = stream.getReader();
  const bytes = new ByteReader(reader);
  let longName: string | null = null;
  let listed = 0;
  const kept = new KeptFiles(into.files);
  try {
    while (into.entries.length < MAX_ENTRIES) {
      const header = await bytes.take(BLOCK);
      if (!header) return false;
      // Two empty blocks end an archive.
      if (header[0] === 0) return true;
      const size = parseInt(field(header, 124, 12).trim() || "0", 8);
      if (!Number.isSafeInteger(size) || size < 0) return false;
      const padding = (BLOCK - (size % BLOCK)) % BLOCK;
      const type = String.fromCharCode(header[156]!);
      if (type === "g" && size <= MAX_NAME_BYTES) {
        const text = await bytes.take(size);
        if (!text || !(await bytes.skip(padding))) return false;
        const commit = /(?:^|\n)\d+ comment=([0-9a-f]{40,64})\n/.exec(
          decoder.decode(text),
        )?.[1];
        if (commit) into.onCommit(commit);
        continue;
      }
      if (type === "x" || type === "L") {
        // The next entry's name, when it is long or not plain ASCII.
        if (size > MAX_NAME_BYTES) return false;
        const text = await bytes.take(size);
        if (!text || !(await bytes.skip(padding))) return false;
        const written = decoder.decode(text);
        longName =
          type === "L"
            ? written.replace(/\0[\s\S]*$/, "")
            : (/(?:^|\n)\d+ path=([^\n]*)\n/.exec(written)?.[1] ?? longName);
        continue;
      }
      const prefix = field(header, 345, 155);
      const name: string =
        longName ?? `${prefix ? `${prefix}/` : ""}${field(header, 0, 100)}`;
      longName = null;
      // Everything lies in one folder named after the repository and commit.
      const path = name.slice(name.indexOf("/") + 1).replace(/\/$/, "");
      listed += path.length;
      if (listed > MAX_LISTED_CHARACTERS) return false;
      if (
        path &&
        name.includes("/") &&
        LISTED.test(type) &&
        isWithinLimits(path, into.leftOut)
      ) {
        into.entries.push({
          path,
          type: type === "5" ? "tree" : "blob",
          size,
        });
        const worth = type === "0" ? worthOf(path, size) : 0;
        if (kept.admits(size, worth)) {
          const content = await bytes.take(size);
          if (!content || !(await bytes.skip(padding))) return false;
          kept.add(path, content, worth);
          continue;
        }
      }
      if (!(await bytes.skip(size + padding))) return false;
    }
    return false;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * Starts reading a repository's default branch. Without `headers` only a
 * public one answers, so what arrives may be shown to anyone. Never throws:
 * `done` says whether all of it arrived.
 */
export function startRepositoryArchive(params: {
  username: string;
  repo: string;
  /** A commit, branch or "refs/pull/1/head"; the default branch without it. */
  ref?: string;
  /** The caller's own GitHub credentials, for a private repository. */
  headers?: HeadersInit;
  worthOf: ArchiveWorth;
  signal?: AbortSignal;
}): RepositoryArchive {
  const controller = new AbortController();
  const signal = params.signal
    ? AbortSignal.any([params.signal, controller.signal])
    : controller.signal;
  const entries: ArchiveEntry[] = [];
  const files = new Map<string, Uint8Array>();
  const leftOut: LeftOut = { longPaths: 0, deepPaths: 0 };
  let commit: string | null = null;
  const ref = params.ref
    ? params.ref.split("/").map(encodeURIComponent).join("/")
    : null;
  const name = `${encodeURIComponent(params.username)}/${encodeURIComponent(params.repo)}`;
  const get = (url: string, headers?: HeadersInit) =>
    fetch(url, { signal, cache: "no-store", redirect: "manual", headers });
  const read = async (): Promise<boolean> => {
    let url = `${PUBLIC_HOST}/${name}/tar.gz/${ref ?? "HEAD"}`;
    if (params.headers) {
      const answer = await get(
        `https://api.github.com/repos/${name}/tarball${ref ? `/${ref}` : ""}`,
        params.headers,
      );
      await answer.body?.cancel();
      // The address holds a short-lived key of its own: no credentials go there.
      url = answer.headers.get("location") ?? "";
      if (new URL(url).origin !== PUBLIC_HOST) return false;
    }
    const response = await get(url);
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return false;
    }
    return unpackTar(
      response.body.pipeThrough(
        new DecompressionStream("gzip") as ReadableWritablePair<
          Uint8Array,
          Uint8Array
        >,
      ),
      { entries, files, leftOut, onCommit: (found) => (commit = found) },
      params.worthOf,
    );
  };
  return {
    startedAt: Date.now(),
    done: read().catch(() => false),
    entries,
    files,
    leftOut,
    commit: () => commit,
    // With a word for a reason: without one, the exception made for it
    // remembers the functions on its stack, those hold every file read so far,
    // and Workers keep the signal long after the run (37 MB after two runs).
    stop: () => controller.abort("archive no longer needed"),
  };
}
