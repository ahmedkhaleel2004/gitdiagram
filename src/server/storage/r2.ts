import type * as S3Sdk from "@aws-sdk/client-s3";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { cloudflareContext } from "~/server/cloudflare-context";

import { assertLiveStorageAllowedForTests, readRequiredEnv } from "./config";

let client: S3Sdk.S3Client | null = null;
let s3ModulePromise: Promise<typeof S3Sdk> | null = null;
/** The most one small R2 call may take, its retries included. */
export const R2_REQUEST_TIMEOUT_MS = 10_000;
/**
 * The most one attempt at a small request may take. The SDK makes up to three
 * attempts, and each gets its own timeout: a single stalled attempt used to
 * spend the whole budget, so a slow R2 answer failed the page outright.
 */
export const R2_ATTEMPT_TIMEOUT_MS = 3_000;
const R2_MAX_ATTEMPTS = 3;

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

interface WorkersR2Object {
  key: string;
  uploaded?: Date;
  httpEtag?: string;
  etag?: string;
}

interface WorkersR2ObjectBody extends WorkersR2Object {
  body: ReadableStream<Uint8Array<ArrayBuffer>>;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

interface WorkersR2Bucket {
  get(key: string): Promise<WorkersR2ObjectBody | null>;
  head(key: string): Promise<WorkersR2Object | null>;
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView,
    options?: {
      httpMetadata?: { contentType?: string; contentEncoding?: string };
      onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
    },
  ): Promise<WorkersR2Object | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    objects: WorkersR2Object[];
    truncated: boolean;
    cursor?: string;
  }>;
}

function isWorkersR2Bucket(value: unknown): value is WorkersR2Bucket {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as WorkersR2Bucket).get === "function" &&
    typeof (value as WorkersR2Bucket).put === "function" &&
    typeof (value as WorkersR2Bucket).head === "function" &&
    typeof (value as WorkersR2Bucket).delete === "function" &&
    typeof (value as WorkersR2Bucket).list === "function"
  );
}

/**
 * Native Cloudflare Workers R2 binding for this bucket when running inside a
 * Worker that binds `R2_PUBLIC` / `R2_PRIVATE`. Avoids SigV4 signing, AWS SDK
 * initialization, and per-call HTTPS connections (`keepAlive: false`). Falls
 * back to the S3 SDK on Node/containers, tests, or unknown buckets.
 */
function nativeBucket(bucket: string): WorkersR2Bucket | null {
  assertLiveStorageAllowedForTests("R2");
  const env = cloudflareContext()?.env;
  if (!env || !bucket) return null;
  const publicBucket = process.env.R2_PUBLIC_BUCKET?.trim();
  if (
    publicBucket &&
    bucket === publicBucket &&
    isWorkersR2Bucket(env.R2_PUBLIC)
  )
    return env.R2_PUBLIC;
  const privateBucket = process.env.R2_PRIVATE_BUCKET?.trim();
  if (
    privateBucket &&
    bucket === privateBucket &&
    isWorkersR2Bucket(env.R2_PRIVATE)
  )
    return env.R2_PRIVATE;
  return null;
}

/** The waits between the attempts of a native read (three at most). */
const NATIVE_READ_WAITS_MS = [100, 300];

/**
 * A read through the binding, tried again after a passing failure, as the S3
 * SDK does by itself for the client's reads. The binding's errors do not say
 * reliably which ones pass, and a read changes nothing, so any is tried
 * again. No attempt starts without the time for it in the call's budget.
 */
async function retriedNativeRead<T>(read: () => Promise<T>): Promise<T> {
  const lastStart = Date.now() + R2_REQUEST_TIMEOUT_MS - R2_ATTEMPT_TIMEOUT_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      const wait = NATIVE_READ_WAITS_MS[attempt];
      if (wait === undefined || Date.now() + wait > lastStart) throw error;
      // Never the key: it can name a private repository.
      console.warn(
        JSON.stringify({
          event: "r2.read_retried",
          attempt: attempt + 1,
          error:
            error instanceof Error ? error.message.slice(0, 200) : "unknown",
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

function preconditionFailedError(key: string): Error {
  return Object.assign(new Error(`R2 precondition failed for ${key}.`), {
    name: "PreconditionFailed",
  });
}

/**
 * The JSON bytes of an object stored gzipped with `Content-Encoding: gzip`.
 * Node's handler returns it as stored. A Worker's `fetch` has already
 * decompressed it, so only bytes that still start with the gzip signature are
 * inflated (JSON never starts with 0x1f).
 */
async function gunzipStored(body: Uint8Array): Promise<Buffer> {
  return body[0] === 0x1f && body[1] === 0x8b
    ? gunzipAsync(body)
    : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

export interface ObjectReadResult<T> {
  value: T;
  etag: string;
}

export type ObjectWriteCondition = { ifMatch: string } | { ifNoneMatch: true };

/**
 * Per-call timeouts: one per attempt (a request body of `bytes`, such as an
 * MP4 upload, gets a second more per MB) and one over every attempt.
 */
function requestOptions(bytes = 0) {
  const attempt = R2_ATTEMPT_TIMEOUT_MS + Math.ceil(bytes / 2 ** 20) * 1_000;
  return {
    requestTimeout: attempt,
    abortSignal: AbortSignal.timeout(
      Math.max(R2_REQUEST_TIMEOUT_MS, attempt * R2_MAX_ATTEMPTS + 1_000),
    ),
  };
}

/**
 * How the client sends requests. On Node, the SDK's own handler with our
 * timeouts. On Cloudflare Workers that handler runs on an emulation of Node's
 * sockets whose pooled connections outlive the request that opened them:
 * about one R2 call in ten made after a response (the browse index update)
 * failed with "socket did not establish a connection". There the client uses
 * the platform's `fetch`, as the SDK does in its own Worker builds.
 */
async function requestHandler() {
  if (!cloudflareContext())
    return {
      connectionTimeout: 2_000,
      requestTimeout: R2_ATTEMPT_TIMEOUT_MS,
      // Without this an attempt past its timeout only logs a warning.
      throwOnRequestTimeout: true,
    };
  const { FetchHttpHandler } = await import("@smithy/fetch-http-handler");
  return new FetchHttpHandler({
    requestTimeout: R2_ATTEMPT_TIMEOUT_MS,
    keepAlive: false,
  });
}

async function getClient() {
  assertLiveStorageAllowedForTests("R2");

  s3ModulePromise ??= import("@aws-sdk/client-s3");
  const s3 = await s3ModulePromise;

  client ??= new s3.S3Client({
    region: "auto",
    endpoint: `https://${readRequiredEnv("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: readRequiredEnv("R2_ACCESS_KEY_ID"),
      secretAccessKey: readRequiredEnv("R2_SECRET_ACCESS_KEY"),
    },
    maxAttempts: R2_MAX_ATTEMPTS,
    requestHandler: await requestHandler(),
    // A Worker's `fetch` decompresses gzipped objects before the SDK sees
    // them, so the stored checksum (of the compressed bytes) cannot match.
    ...(cloudflareContext()
      ? { responseChecksumValidation: "WHEN_REQUIRED" as const }
      : {}),
  });

  return { client, s3 };
}

function isNotFoundError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return (
    error.name === "NoSuchKey" ||
    error.name === "NotFound" ||
    error.message.includes("NotFound") ||
    error.message.includes("NoSuchKey")
  );
}

export async function getJsonObject<T>(
  bucket: string,
  key: string,
): Promise<T | null> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const body = await retriedNativeRead(async () => {
      const object = await r2.get(key);
      return object ? await object.text() : null;
    });
    return body ? (JSON.parse(body) as T) : null;
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.GetObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
      requestOptions(),
    );

    const body = await response.Body?.transformToString();
    if (!body) {
      return null;
    }

    return JSON.parse(body) as T;
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/** A JSON object with its ETag, for a write that only replaces this one. */
export async function getJsonObjectWithEtag<T>(
  bucket: string,
  key: string,
): Promise<ObjectReadResult<T> | null> {
  const result = (body: string | undefined, etag: string | undefined) => {
    if (!body) return null;
    if (!etag) throw new Error(`R2 object ${key} did not include an ETag.`);
    return { value: JSON.parse(body) as T, etag };
  };
  const r2 = nativeBucket(bucket);
  if (r2) {
    return retriedNativeRead(async () => {
      const object = await r2.get(key);
      return object ? result(await object.text(), object.etag) : null;
    });
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.GetObjectCommand({ Bucket: bucket, Key: key }),
      requestOptions(),
    );
    return result(await response.Body?.transformToString(), response.ETag);
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

export async function putJsonObject(
  bucket: string,
  key: string,
  payload: unknown,
  // { ifMatch } (an ETag of getJsonObjectWithEtag's) replaces only that very
  // object, and throws PreconditionFailed when another, or none, is there.
  condition?: { ifMatch: string },
): Promise<void> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const stored = await r2.put(key, JSON.stringify(payload), {
      httpMetadata: { contentType: "application/json" },
      ...(condition ? { onlyIf: { etagMatches: condition.ifMatch } } : {}),
    });
    if (condition && stored === null) throw preconditionFailedError(key);
    return;
  }
  const { client: storageClient, s3 } = await getClient();
  await storageClient.send(
    new s3.PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: JSON.stringify(payload),
      ContentType: "application/json",
      ...(condition ? { IfMatch: condition.ifMatch } : {}),
    }),
    requestOptions(),
  );
}

export async function getBinaryObject(
  bucket: string,
  key: string,
): Promise<Buffer | null> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const object = await r2.get(key);
    if (!object) return null;
    return Buffer.from(await object.arrayBuffer());
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.GetObjectCommand({ Bucket: bucket, Key: key }),
      requestOptions(),
    );
    const bytes = await response.Body?.transformToByteArray();
    return bytes ? Buffer.from(bytes) : null;
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * An object's bytes as they arrive, exactly as stored (write it without a
 * Content-Encoding, or a fetch on the way may decompress it), or null if it
 * does not exist. For objects too big to hold whole next to what they decode
 * into.
 */
export async function getObjectStream(
  bucket: string,
  key: string,
): Promise<ReadableStream<Uint8Array<ArrayBuffer>> | null> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const object = await r2.get(key);
    return object ? object.body : null;
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.GetObjectCommand({ Bucket: bucket, Key: key }),
      requestOptions(),
    );
    return (
      (response.Body?.transformToWebStream() as
        ReadableStream<Uint8Array<ArrayBuffer>> | undefined) ?? null
    );
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

export async function putBinaryObject(
  bucket: string,
  key: string,
  body: Buffer,
  contentType: string,
  // { ifNoneMatch: true } writes only a new object, never over one.
  condition?: { ifNoneMatch: true },
): Promise<void> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const stored = await r2.put(key, body, {
      httpMetadata: { contentType },
      ...(condition?.ifNoneMatch ? { onlyIf: { etagDoesNotMatch: "*" } } : {}),
    });
    if (condition?.ifNoneMatch && stored === null)
      throw preconditionFailedError(key);
    return;
  }
  const { client: storageClient, s3 } = await getClient();
  await storageClient.send(
    new s3.PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      ...(condition?.ifNoneMatch ? { IfNoneMatch: "*" } : {}),
    }),
    requestOptions(body.byteLength),
  );
}

/** Every key under a prefix, with its last-modified time. */
export async function listObjects(
  bucket: string,
  prefix: string,
): Promise<Array<{ key: string; lastModified: Date | null }>> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const objects: Array<{ key: string; lastModified: Date | null }> = [];
    let cursor: string | undefined;
    do {
      const page = await r2.list({ prefix, cursor });
      for (const item of page.objects) {
        if (item.key) {
          objects.push({
            key: item.key,
            lastModified: item.uploaded ?? null,
          });
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return objects;
  }
  const { client: storageClient, s3 } = await getClient();
  const objects: Array<{ key: string; lastModified: Date | null }> = [];
  let token: string | undefined;
  do {
    const page = await storageClient.send(
      new s3.ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: token,
      }),
      requestOptions(),
    );
    for (const item of page.Contents ?? [])
      if (item.Key)
        objects.push({
          key: item.Key,
          lastModified: item.LastModified ?? null,
        });
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return objects;
}

/** An object's last-modified time, or null if it does not exist. */
export async function getObjectInfo(
  bucket: string,
  key: string,
): Promise<{ lastModified: Date | null } | null> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const head = await r2.head(key);
    return head ? { lastModified: head.uploaded ?? null } : null;
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.HeadObjectCommand({ Bucket: bucket, Key: key }),
      requestOptions(),
    );
    return { lastModified: response.LastModified ?? null };
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

export async function hasObject(bucket: string, key: string): Promise<boolean> {
  return (await getObjectInfo(bucket, key)) !== null;
}

/** A short-lived signed GET URL that downloads the object under `filename`. */
export async function presignObjectDownload(
  bucket: string,
  key: string,
  options: { filename: string; expiresInSeconds: number },
): Promise<string> {
  const { client: storageClient, s3 } = await getClient();
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  return getSignedUrl(
    storageClient,
    new s3.GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${options.filename.replace(/[^\w.-]/g, "_")}"`,
    }),
    { expiresIn: options.expiresInSeconds },
  );
}

export async function getGzipJsonObject<T>(
  bucket: string,
  key: string,
): Promise<T | null> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const object = await r2.get(key);
    if (!object) return null;
    const body = new Uint8Array(await object.arrayBuffer());
    if (!body.byteLength) return null;
    const decompressed = await gunzipStored(body);
    return JSON.parse(decompressed.toString("utf8")) as T;
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.GetObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
      requestOptions(),
    );

    const body = await response.Body?.transformToByteArray();
    if (!body?.byteLength) {
      return null;
    }

    const decompressed = await gunzipStored(body);
    return JSON.parse(decompressed.toString("utf8")) as T;
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

export async function getGzipJsonObjectWithEtag<T>(
  bucket: string,
  key: string,
): Promise<ObjectReadResult<T> | null> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const object = await r2.get(key);
    if (!object) return null;
    const body = new Uint8Array(await object.arrayBuffer());
    if (!body.byteLength) return null;
    const etag = object.httpEtag ?? (object.etag ? `"${object.etag}"` : "");
    if (!etag) {
      throw new Error(`R2 object ${key} did not include an ETag.`);
    }
    const decompressed = await gunzipStored(body);
    return {
      value: JSON.parse(decompressed.toString("utf8")) as T,
      etag,
    };
  }
  try {
    const { client: storageClient, s3 } = await getClient();
    const response = await storageClient.send(
      new s3.GetObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
      requestOptions(),
    );

    const body = await response.Body?.transformToByteArray();
    if (!body?.byteLength) {
      return null;
    }
    if (!response.ETag) {
      throw new Error(`R2 object ${key} did not include an ETag.`);
    }

    const decompressed = await gunzipStored(body);
    return {
      value: JSON.parse(decompressed.toString("utf8")) as T,
      etag: response.ETag,
    };
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/** Arrays longer than this are written to JSON a batch at a time. */
const JSON_ARRAY_BATCH = 1_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    typeof (value as { toJSON?: unknown }).toJSON !== "function"
  );
}

/**
 * `JSON.stringify(payload)`, a piece at a time: an object's long arrays (the
 * browse index snapshot's 300k entries made a 41 MB string) are written a
 * batch of elements at a time. The pieces join to exactly the same text.
 */
function* jsonPieces(payload: Record<string, unknown>): Generator<string> {
  let separator = "{";
  for (const [name, value] of Object.entries(payload)) {
    if (
      value === undefined ||
      typeof value === "function" ||
      typeof value === "symbol"
    ) {
      continue;
    }
    yield `${separator}${JSON.stringify(name)}:`;
    separator = ",";
    if (Array.isArray(value) && value.length > JSON_ARRAY_BATCH) {
      for (let start = 0; start < value.length; start += JSON_ARRAY_BATCH) {
        const batch = JSON.stringify(
          value.slice(start, start + JSON_ARRAY_BATCH),
        );
        yield `${start === 0 ? "[" : ","}${batch.slice(1, -1)}`;
      }
      yield "]";
    } else {
      yield JSON.stringify(value);
    }
  }
  yield separator === "{" ? "{}" : "}";
}

/**
 * The gzipped JSON of a payload. One with a long array is compressed as its
 * text is made, so the whole text is never held at once.
 */
async function gzipJson(payload: unknown): Promise<Buffer> {
  if (
    !isPlainObject(payload) ||
    !Object.values(payload).some(
      (value) => Array.isArray(value) && value.length > JSON_ARRAY_BATCH,
    )
  ) {
    return gzipAsync(JSON.stringify(payload));
  }
  const pieces = jsonPieces(payload);
  const encoder = new TextEncoder();
  const reader = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const next = pieces.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
  })
    .pipeThrough(new CompressionStream("gzip"))
    .getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function putGzipJsonObject(
  bucket: string,
  key: string,
  payload: unknown,
  condition?: ObjectWriteCondition,
): Promise<void> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    const body = await gzipJson(payload);
    const stored = await r2.put(key, body, {
      httpMetadata: {
        contentEncoding: "gzip",
        contentType: "application/json",
      },
      ...(condition && "ifMatch" in condition
        ? { onlyIf: { etagMatches: condition.ifMatch } }
        : condition && "ifNoneMatch" in condition
          ? { onlyIf: { etagDoesNotMatch: "*" } }
          : {}),
    });
    if (condition && stored === null) throw preconditionFailedError(key);
    return;
  }
  const [body, { client: storageClient, s3 }] = await Promise.all([
    gzipJson(payload),
    getClient(),
  ]);

  await storageClient.send(
    new s3.PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentEncoding: "gzip",
      ContentType: "application/json",
      ...(condition && "ifMatch" in condition
        ? { IfMatch: condition.ifMatch }
        : {}),
      ...(condition && "ifNoneMatch" in condition ? { IfNoneMatch: "*" } : {}),
    }),
    requestOptions(),
  );
}

export async function deleteObject(bucket: string, key: string): Promise<void> {
  const r2 = nativeBucket(bucket);
  if (r2) {
    await r2.delete(key);
    return;
  }
  const { client: storageClient, s3 } = await getClient();
  await storageClient.send(
    new s3.DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
    requestOptions(),
  );
}

export async function checkR2Bucket(bucket: string): Promise<void> {
  // Exercise the same authenticated GetObject path used by the application.
  // A missing sentinel is a successful readiness result; permission failures
  // and transport errors still propagate.
  await getJsonObject(
    bucket,
    "_meta/gitdiagram-readiness-sentinel-does-not-exist.json",
  );
}
