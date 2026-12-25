/**
 * The hashed script, style and font files of the last builds, kept in Workers
 * KV as well as with the Workers that serve them.
 *
 * A deploy takes up to about 25 seconds to reach every machine. Meanwhile one
 * machine answers with a new page, and the next, where the edge Worker and the
 * site's Worker behind it are both still the old ones, has never heard of that
 * page's files. So a deploy writes them to KV before anything goes live
 * (scripts/cf-static-files.mjs), and the edge Worker, old or new, looks there
 * for a file it was not deployed with (cloudflare/edge-handler.ts). Names are
 * content hashes: nobody asks for one before its file exists, so no location
 * remembers it as missing.
 */
export const STATIC_FILES_PATH = "/_next/static/";

/** A week, as long as the deploy keeps earlier builds' files. */
export const STATIC_FILES_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface StaticFileMetadata {
  /** The file's Content-Type. */
  type: string;
}

export const staticFileKey = (pathname: string): string => `static:${pathname}`;

const TYPES: Record<string, string> = {
  css: "text/css",
  ico: "image/x-icon",
  jpg: "image/jpeg",
  js: "text/javascript",
  json: "application/json",
  mjs: "text/javascript",
  png: "image/png",
  svg: "image/svg+xml",
  // Workers Assets' type for it; Turbopack copies worker sources to media/.
  ts: "video/mp2t",
  ttf: "font/ttf",
  wasm: "application/wasm",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
};

export const staticFileType = (path: string): string =>
  TYPES[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";
