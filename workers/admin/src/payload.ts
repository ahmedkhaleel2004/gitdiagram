import { brotliCompressSync, constants } from "node:zlib";

export interface EncodedPayload<T = string> {
  json: T;
  gz: Uint8Array;
  br: Uint8Array;
}

const textEnc = new TextEncoder();
export function packPayload(json: string): EncodedPayload {
  const bytes = textEnc.encode(json);
  return {
    json,
    gz: Bun.gzipSync(bytes),
    br: brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
    }),
  };
}

// Large private archives cross the worker boundary once as shared bytes. No
// full-directory string is copied or decoded on the HTTP thread.
export function packSharedPayload(json: string): EncodedPayload<Uint8Array> {
  const packed = packPayload(json);
  function share(bytes: Uint8Array) {
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
    shared.set(bytes);
    return shared;
  }
  return {
    json: share(textEnc.encode(json)),
    br: share(packed.br),
    gz: share(packed.gz),
  };
}
