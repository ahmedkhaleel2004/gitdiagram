import type { RepositoryPathType } from "./github";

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

interface ArchiveEntry {
  path: string;
  type: RepositoryPathType;
  size: number;
}

export interface RepositoryArchive {
  /** True once everything has arrived, false when it broke off. */
  done: Promise<boolean>;
  /** What has arrived so far, in the repository's own order. */
  entries: ArchiveEntry[];
  files: Map<string, Uint8Array>;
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
  into: Pick<RepositoryArchive, "entries" | "files">,
  isWanted: (path: string, size: number) => boolean,
): Promise<boolean> {
  const reader = stream.getReader();
  const bytes = new ByteReader(reader);
  let longName: string | null = null;
  let kept = 0;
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
      if (path && name.includes("/") && LISTED.test(type)) {
        into.entries.push({
          path,
          type: type === "5" ? "tree" : "blob",
          size,
        });
        if (
          type === "0" &&
          kept + size <= MAX_KEPT_BYTES &&
          isWanted(path, size)
        ) {
          const content = await bytes.take(size);
          if (!content || !(await bytes.skip(padding))) return false;
          into.files.set(path, content);
          kept += size;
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
  /** The caller's own GitHub credentials, for a private repository. */
  headers?: HeadersInit;
  isWanted: (path: string, size: number) => boolean;
  signal?: AbortSignal;
}): RepositoryArchive {
  const controller = new AbortController();
  const signal = params.signal
    ? AbortSignal.any([params.signal, controller.signal])
    : controller.signal;
  const entries: ArchiveEntry[] = [];
  const files = new Map<string, Uint8Array>();
  const name = `${encodeURIComponent(params.username)}/${encodeURIComponent(params.repo)}`;
  const get = (url: string, headers?: HeadersInit) =>
    fetch(url, { signal, cache: "no-store", redirect: "manual", headers });
  const read = async (): Promise<boolean> => {
    let url = `${PUBLIC_HOST}/${name}/tar.gz/HEAD`;
    if (params.headers) {
      const answer = await get(
        `https://api.github.com/repos/${name}/tarball`,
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
      { entries, files },
      params.isWanted,
    );
  };
  return {
    done: read().catch(() => false),
    entries,
    files,
    stop: () => controller.abort(),
  };
}
