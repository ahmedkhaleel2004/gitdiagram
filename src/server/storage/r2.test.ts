import { gunzipSync, gzipSync } from "node:zlib";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const sdk = vi.hoisted(() => ({
  config: undefined as Record<string, unknown> | undefined,
  send: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", () => {
  class Command {
    constructor(readonly input: unknown) {}
  }
  return {
    S3Client: class {
      constructor(config: Record<string, unknown>) {
        sdk.config = config;
      }
      send = sdk.send;
    },
    GetObjectCommand: class extends Command {},
    PutObjectCommand: class extends Command {},
    HeadObjectCommand: class extends Command {},
  };
});

import {
  deleteObject,
  getBinaryObject,
  getGzipJsonObject,
  getGzipJsonObjectWithEtag,
  getJsonObject,
  getObjectInfo,
  getObjectStream,
  listObjects,
  putBinaryObject,
  putGzipJsonObject,
  putJsonObject,
  R2_ATTEMPT_TIMEOUT_MS,
  R2_REQUEST_TIMEOUT_MS,
} from "./r2";

type SendOptions = { requestTimeout: number; abortSignal: AbortSignal };

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = {
    ...originalEnv,
    ALLOW_LIVE_STORAGE_IN_TESTS: "1",
    R2_ACCOUNT_ID: "account",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
  };
  sdk.send.mockReset();
});
afterAll(() => {
  process.env = { ...originalEnv };
});
afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for("__cloudflare-context__")
  ];
});

describe("R2 timeouts", () => {
  it("gives every attempt its own timeout, and makes it an error", async () => {
    sdk.send.mockResolvedValue({
      Body: { transformToString: async () => '{"ok":true}' },
    });
    await expect(getJsonObject("bucket", "key")).resolves.toEqual({
      ok: true,
    });
    expect(sdk.config).toMatchObject({
      maxAttempts: 3,
      requestHandler: {
        requestTimeout: R2_ATTEMPT_TIMEOUT_MS,
        throwOnRequestTimeout: true,
      },
    });
    const options = sdk.send.mock.calls[0]![1] as SendOptions;
    expect(options.requestTimeout).toBe(R2_ATTEMPT_TIMEOUT_MS);
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("keeps three attempts inside the overall bound for small requests", () => {
    expect(R2_ATTEMPT_TIMEOUT_MS * 3).toBeLessThan(R2_REQUEST_TIMEOUT_MS);
  });

  it("allows a large upload more time per attempt", async () => {
    sdk.send.mockResolvedValue({});
    await putBinaryObject(
      "bucket",
      "film.mp4",
      Buffer.alloc(20 * 2 ** 20),
      "video/mp4",
    );
    const options = sdk.send.mock.calls[0]![1] as SendOptions;
    expect(options.requestTimeout).toBe(R2_ATTEMPT_TIMEOUT_MS + 20_000);
  });
});

describe("object info", () => {
  it("reports when an object was written, or null when it is missing", async () => {
    const lastModified = new Date("2026-09-24T08:06:45.000Z");
    sdk.send.mockResolvedValueOnce({ LastModified: lastModified });
    await expect(getObjectInfo("bucket", "poster.jpg")).resolves.toEqual({
      lastModified,
    });
    sdk.send.mockRejectedValueOnce(
      Object.assign(new Error("NotFound"), { name: "NotFound" }),
    );
    await expect(getObjectInfo("bucket", "missing.jpg")).resolves.toBeNull();
  });
});

describe("native Cloudflare Workers R2 bindings", () => {
  function fakeBinding() {
    const store = new Map<
      string,
      { body: Buffer; etag: string; uploaded: Date }
    >();
    let seq = 0;
    return {
      store,
      get: vi.fn(async (key: string) => {
        const item = store.get(key);
        if (!item) return null;
        return {
          key,
          uploaded: item.uploaded,
          etag: item.etag,
          httpEtag: `"${item.etag}"`,
          text: async () => item.body.toString("utf8"),
          body: new Blob([new Uint8Array(item.body)]).stream(),
          arrayBuffer: async () =>
            item.body.buffer.slice(
              item.body.byteOffset,
              item.body.byteOffset + item.body.byteLength,
            ),
        };
      }),
      head: vi.fn(async (key: string) => {
        const item = store.get(key);
        return item
          ? {
              key,
              uploaded: item.uploaded,
              etag: item.etag,
              httpEtag: `"${item.etag}"`,
            }
          : null;
      }),
      put: vi.fn(
        async (
          key: string,
          value: string | ArrayBuffer | ArrayBufferView,
          options?: {
            onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
          },
        ) => {
          // As workerd does.
          if (options?.onlyIf?.etagMatches?.includes('"'))
            throw new TypeError(
              "Conditional ETag should not be wrapped in quotes",
            );
          const existing = store.get(key);
          if (options?.onlyIf?.etagDoesNotMatch === "*" && existing)
            return null;
          if (
            options?.onlyIf?.etagMatches &&
            existing?.etag !== options.onlyIf.etagMatches
          )
            return null;
          const body =
            typeof value === "string"
              ? Buffer.from(value, "utf8")
              : Buffer.isBuffer(value)
                ? value
                : ArrayBuffer.isView(value)
                  ? Buffer.from(
                      value.buffer,
                      value.byteOffset,
                      value.byteLength,
                    )
                  : Buffer.from(value);
          const etag = `etag-${++seq}`;
          const uploaded = new Date("2026-12-09T00:00:00Z");
          store.set(key, { body, etag, uploaded });
          return { key, uploaded, etag, httpEtag: `"${etag}"` };
        },
      ),
      delete: vi.fn(async (key: string) => {
        store.delete(key);
      }),
      list: vi.fn(async ({ prefix = "" }: { prefix?: string } = {}) => {
        const objects = [...store.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, v]) => ({ key, uploaded: v.uploaded }));
        return { objects, truncated: false };
      }),
    };
  }

  it("uses R2_PUBLIC and R2_PRIVATE bindings directly without invoking the S3 SDK", async () => {
    const pub = fakeBinding();
    const priv = fakeBinding();
    process.env.R2_PUBLIC_BUCKET = "pub-bucket";
    process.env.R2_PRIVATE_BUCKET = "priv-bucket";
    (globalThis as Record<symbol, unknown>)[
      Symbol.for("__cloudflare-context__")
    ] = { env: { R2_PUBLIC: pub, R2_PRIVATE: priv } };

    await putJsonObject("pub-bucket", "public/v1/a/b.json", { hello: "pub" });
    await putJsonObject("priv-bucket", "private/v1/x/a/b.json", {
      secret: true,
    });
    await expect(
      getJsonObject("pub-bucket", "public/v1/a/b.json"),
    ).resolves.toEqual({ hello: "pub" });
    await expect(
      getJsonObject("pub-bucket", "private/v1/x/a/b.json"),
    ).resolves.toBeNull();
    await expect(
      getJsonObject("priv-bucket", "private/v1/x/a/b.json"),
    ).resolves.toEqual({ secret: true });

    await putBinaryObject(
      "pub-bucket",
      "video/v1/a/b/poster.jpg",
      Buffer.from([1, 2, 3]),
      "image/jpeg",
      { ifNoneMatch: true },
    );
    await expect(
      putBinaryObject(
        "pub-bucket",
        "video/v1/a/b/poster.jpg",
        Buffer.from([4, 5]),
        "image/jpeg",
        { ifNoneMatch: true },
      ),
    ).rejects.toMatchObject({ name: "PreconditionFailed" });
    await expect(
      getBinaryObject("pub-bucket", "video/v1/a/b/poster.jpg"),
    ).resolves.toEqual(Buffer.from([1, 2, 3]));
    await expect(
      getObjectInfo("pub-bucket", "video/v1/a/b/poster.jpg"),
    ).resolves.toEqual({ lastModified: new Date("2026-12-09T00:00:00Z") });

    await putGzipJsonObject(
      "pub-bucket",
      "manifest.json.gz",
      { total: 42 },
      { ifNoneMatch: true },
    );
    const read = await getGzipJsonObjectWithEtag<{ total: number }>(
      "pub-bucket",
      "manifest.json.gz",
    );
    expect(read?.value).toEqual({ total: 42 });
    expect(read?.etag).toMatch(/^etag-\d+$/);
    await expect(
      getGzipJsonObject("pub-bucket", "manifest.json.gz"),
    ).resolves.toEqual({ total: 42 });
    await expect(
      putGzipJsonObject(
        "pub-bucket",
        "manifest.json.gz",
        { total: 43 },
        { ifMatch: "wrong" },
      ),
    ).rejects.toMatchObject({ name: "PreconditionFailed" });
    await putGzipJsonObject(
      "pub-bucket",
      "manifest.json.gz",
      { total: 43 },
      { ifMatch: read!.etag },
    );
    // Stored as real gzip bytes.
    expect(pub.store.get("manifest.json.gz")!.body.subarray(0, 2)).toEqual(
      gzipSync("{}").subarray(0, 2),
    );

    // A long array is written a batch at a time, to exactly the same text.
    const snapshot = {
      version: 3,
      skipped: undefined,
      generation: "g",
      entries: Array.from({ length: 2_345 }, (_, index) => ({
        username: `owner-${index}`,
        repo: index % 2 ? "repo" : 'r"é\u2028',
        stargazerCount: index % 7 ? index : null,
        missing: undefined,
      })),
      tail: [1, undefined, "x"],
      date: new Date("2026-12-09T00:00:00Z"),
    };
    await putGzipJsonObject("pub-bucket", "snapshot.json.gz", snapshot);
    expect(
      gunzipSync(pub.store.get("snapshot.json.gz")!.body).toString("utf8"),
    ).toBe(JSON.stringify(snapshot));
    await putGzipJsonObject("pub-bucket", "empty.json.gz", {
      entries: Array.from({ length: 1_001 }, () => 0),
    });
    await expect(
      getGzipJsonObject("pub-bucket", "empty.json.gz"),
    ).resolves.toEqual({ entries: Array.from({ length: 1_001 }, () => 0) });

    // An object's stored bytes as they arrive.
    await putBinaryObject(
      "pub-bucket",
      "columns.bin.gz",
      Buffer.from([7, 8, 9]),
      "application/gzip",
    );
    const stream = await getObjectStream("pub-bucket", "columns.bin.gz");
    expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(
      new Uint8Array([7, 8, 9]),
    );
    await expect(getObjectStream("pub-bucket", "nope")).resolves.toBeNull();

    const listed = await listObjects("pub-bucket", "public/");
    expect(listed.map((o) => o.key)).toEqual(["public/v1/a/b.json"]);
    await deleteObject("pub-bucket", "public/v1/a/b.json");
    await expect(
      getJsonObject("pub-bucket", "public/v1/a/b.json"),
    ).resolves.toBeNull();

    // S3 SDK was never touched.
    expect(sdk.send).not.toHaveBeenCalled();

    // Unknown bucket still falls back to S3 SDK.
    sdk.send.mockResolvedValueOnce({
      Body: { transformToString: async () => '{"other":1}' },
    });
    await expect(getJsonObject("other-bucket", "k")).resolves.toEqual({
      other: 1,
    });
    expect(sdk.send).toHaveBeenCalledTimes(1);
  });
});

describe("native reads that fail", () => {
  const bind = (get: () => Promise<unknown>) => {
    process.env.R2_PUBLIC_BUCKET = "pub-bucket";
    const unused = async () => null;
    (globalThis as Record<symbol, unknown>)[
      Symbol.for("__cloudflare-context__")
    ] = {
      env: {
        R2_PUBLIC: {
          get,
          head: unused,
          put: unused,
          delete: unused,
          list: unused,
        },
      },
    };
  };
  const stored = { text: async () => '{"ok":true}' };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("are tried again after a passing failure, of the request or of its body", async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(new Error("get: Unspecified error (0)"))
      .mockResolvedValueOnce({
        text: () => Promise.reject(new Error("Network connection lost.")),
      })
      .mockResolvedValue(stored);
    bind(get);
    const read = getJsonObject("pub-bucket", "k");
    await vi.runAllTimersAsync();
    await expect(read).resolves.toEqual({ ok: true });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("give up with the storage's own error after three attempts", async () => {
    const get = vi.fn().mockRejectedValue(new Error("R2 is down"));
    bind(get);
    const read = expect(getJsonObject("pub-bucket", "k")).rejects.toThrow(
      "R2 is down",
    );
    await vi.runAllTimersAsync();
    await read;
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("are not tried again without the time for it in the call's budget", async () => {
    const get = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 8_000));
      throw new Error("slow failure");
    });
    bind(get);
    const read = expect(getJsonObject("pub-bucket", "k")).rejects.toThrow(
      "slow failure",
    );
    await vi.runAllTimersAsync();
    await read;
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("read a missing object once", async () => {
    const get = vi.fn().mockResolvedValue(null);
    bind(get);
    await expect(getJsonObject("pub-bucket", "k")).resolves.toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });
});
