#!/usr/bin/env node
// Writes .open-next/assets/_headers: the response headers for static files on
// Cloudflare.
//
// Workers Assets answers static files without running the Worker (free, and
// fast), so next.config.js `headers()` never sees them. This applies the same
// rules to every built asset and writes Cloudflare's `_headers` file, so a
// static file carries the same security and cache headers as on Vercel.
//
// Cloudflare joins the values when two `_headers` rules set one header, so the
// rules written here never overlap: a folder gets one `/*` rule only when all
// files under it share their headers; otherwise its entries get their own.
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ENGINE_VERSION } from "../src/features/explainer/engine.ts";

const assetsDir = ".open-next/assets";
const MAX_RULES = 100; // Cloudflare's limit for a _headers file.

process.env.NODE_ENV = "production";
const { default: nextConfig } = await import("../next.config.js");
const headerRules = await nextConfig.headers();

/** A next.config `source` as a test for a path (the forms this repo uses). */
function matcher(source) {
  const pattern = source
    .split("/")
    .map((part) => {
      if (/^:[A-Za-z]+\*$/.test(part)) return "(?:.*)";
      if (/^:[A-Za-z]+$/.test(part)) return "[^/]+";
      if (part.includes(":") || /[()*+?]/.test(part))
        throw new Error(`Unsupported header source: ${source}`);
      return part.replace(/[.\\^$|[\]{}]/g, "\\$&");
    })
    .join("/")
    // `/x/:path*` also matches `/x`.
    .replace(/\/\(\?:\.\*\)$/, "(?:/.*)?");
  return new RegExp(`^${pattern}$`);
}

const rules = headerRules.map((rule) => {
  if (rule.has || rule.missing)
    throw new Error(`Conditional header rule not supported: ${rule.source}`);
  return { test: matcher(rule.source), headers: rule.headers };
});

/** The headers Vercel would put on this static path. */
function headersFor(path) {
  const headers = new Map();
  // Vercel lets any origin read a static file.
  headers.set("access-control-allow-origin", [
    "Access-Control-Allow-Origin",
    "*",
  ]);
  // Next's own rule for its content-hashed build output.
  if (path.startsWith("/_next/static/"))
    headers.set("cache-control", [
      "Cache-Control",
      "public, max-age=31536000, immutable",
    ]);
  // Later rules override earlier ones, as in Next.
  for (const rule of rules)
    if (rule.test.test(path))
      for (const { key, value } of rule.headers)
        headers.set(key.toLowerCase(), [key, value]);
  // The stage normally discovers shots.js after its handshake and the
  // fonts only once shots.js runs. Fetch all three with the frame's HTML.
  if (path === "/video-engine/stage.html") {
    const fonts = ["Archivo-Variable", "MartianMono-Variable"];
    headers.set("link", [
      "Link",
      [
        `</video-engine/shots.js?v=${ENGINE_VERSION}>; rel=preload; as=script`,
        ...fonts.map(
          (font) =>
            `</video-engine/assets/fonts/${font}.woff2?v=${ENGINE_VERSION}>; rel=preload; as=font; crossorigin`,
        ),
      ].join(", "),
    ]);
  }
  return [...headers.values()].sort(([a], [b]) => a.localeCompare(b));
}

function tree(dir, urlPath) {
  const node = { path: urlPath, children: [], files: [] };
  for (const name of readdirSync(dir).sort()) {
    if (urlPath === "" && name === "_headers") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory())
      node.children.push(tree(full, `${urlPath}/${name}`));
    else node.files.push(`${urlPath}/${name}`);
  }
  return node;
}

const signature = (path) => JSON.stringify(headersFor(path));

/** The one header set every file under `node` shares, or null. */
function uniform(node) {
  const seen = new Set(node.files.map(signature));
  for (const child of node.children) {
    const below = uniform(child);
    if (below === null) return null;
    seen.add(below);
  }
  // A path under the folder that is not a file today (hashed names change
  // between builds) must get the same headers as its siblings.
  seen.add(signature(`${node.path}/__any__`));
  return seen.size === 1 ? [...seen][0] : null;
}

const output = [];
function emit(node) {
  for (const file of node.files) output.push([file, headersFor(file)]);
  for (const child of node.children) {
    if (uniform(child) !== null)
      output.push([`${child.path}/*`, headersFor(`${child.path}/__any__`)]);
    else emit(child);
  }
}
emit(tree(assetsDir, ""));

const lines = [];
let count = 0;
for (const [path, headers] of output) {
  if (!headers.length) continue;
  count += 1;
  lines.push(path, ...headers.map(([key, value]) => `  ${key}: ${value}`), "");
}
if (count > MAX_RULES)
  throw new Error(`_headers would need ${count} rules (limit ${MAX_RULES}).`);
writeFileSync(join(assetsDir, "_headers"), lines.join("\n"));
console.log(`Wrote ${assetsDir}/_headers (${count} rules).`);

// The headers next.config.js puts on every path. OpenNext leaves them off
// redirects, proxy answers and rewritten (PostHog) responses; the Worker entry
// (cloudflare/worker.ts) adds them there.
const sitewide = Object.fromEntries(
  rules
    .filter((rule) => rule.test.test("/__any__/__path__"))
    .flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
);
writeFileSync(".open-next/site-headers.json", JSON.stringify(sitewide));

// OpenNext >= 1.20 with Next.js >= 16.3.8 scopes every cached page under
// `/route-cache/APP_PAGE/<sha256(sourceRoute)>/$<normalizePagePath(pathname)>`.
// Export the exact mapping from this build's manifests so `gitdiagram-edge`
// and `withColoPurge` compute the identical keys without loading OpenNext.
function normalizeAppPath(entry) {
  const pathname = entry.split("/").reduce((acc, segment, index, segments) => {
    if (!segment) return acc;
    if (segment.startsWith("(") && segment.endsWith(")")) return acc;
    if (segment.startsWith("@")) return acc;
    if (
      (segment === "page" || segment === "route") &&
      index === segments.length - 1
    ) {
      return acc;
    }
    return `${acc}/${segment}`;
  }, "");
  return pathname === "" ? "/" : pathname;
}

function normalizePagePath(page) {
  if (/^\/index(\/|$)/.test(page)) return `/index${page}`;
  if (page === "/") return "/index";
  return page.startsWith("/") ? page : `/${page}`;
}

function selectAppPageEntry(route, appPaths) {
  let chosen;
  for (const appPath of appPaths) {
    if (normalizeAppPath(appPath).replace(/%5F/g, "_") !== route) continue;
    if (chosen === undefined) {
      chosen = appPath;
      continue;
    }
    const aHasSlot = appPath.includes("/@");
    const bHasSlot = chosen.includes("/@");
    const cmp =
      aHasSlot && !bHasSlot
        ? -1
        : !aHasSlot && bHasSlot
          ? 1
          : appPath.localeCompare(chosen);
    if (cmp < 0) chosen = appPath;
  }
  return chosen;
}

function routeCachePrefix(sourceRoute) {
  const digest = createHash("sha256").update(sourceRoute).digest("hex");
  const kind = sourceRoute.endsWith("/route") ? "APP_ROUTE" : "APP_PAGE";
  return `/route-cache/${kind}/${digest}/$`;
}

function buildRouteCacheManifest() {
  const nextDir = ".open-next/server-functions/default/.next";
  const prerenderFile = join(nextDir, "prerender-manifest.json");
  const appPathsFile = join(nextDir, "app-path-routes-manifest.json");
  const routesFile = join(nextDir, "routes-manifest.json");
  if (
    !existsSync(prerenderFile) ||
    !existsSync(appPathsFile) ||
    !existsSync(routesFile)
  ) {
    return null;
  }
  const prerender = JSON.parse(readFileSync(prerenderFile, "utf8"));
  const appPathMap = JSON.parse(readFileSync(appPathsFile, "utf8"));
  const routesManifest = JSON.parse(readFileSync(routesFile, "utf8"));
  const appPaths = Object.keys(appPathMap);

  const staticRoutes = {};
  for (const [routePath, info] of Object.entries(prerender.routes ?? {})) {
    const sourceRoute = info.srcRoute ?? routePath;
    const appEntry = selectAppPageEntry(sourceRoute, appPaths);
    if (!appEntry || appEntry.endsWith("/route")) continue;
    staticRoutes[routePath] = {
      key: `${routeCachePrefix(appEntry)}${normalizePagePath(routePath)}`,
      revalidate:
        info.initialRevalidateSeconds === undefined
          ? false
          : info.initialRevalidateSeconds,
    };
  }

  // Static routes that are NOT prerendered (e.g. /browse, /admin, /api/*) must
  // block dynamic catch-alls such as /[username]/[repo].
  const nonPrerenderedStatic = [];
  for (const route of routesManifest.staticRoutes ?? []) {
    if (!Object.hasOwn(staticRoutes, route.page)) {
      nonPrerenderedStatic.push(route.page);
    }
  }

  // Keep Next.js's exact dynamic route precedence. Non-ISR or non-APP_PAGE
  // dynamic routes carry `prefix: null` so they stop later catch-alls like
  // `/[username]/[repo]` from matching them. A cached route handler's keys go
  // in `handler`, for `revalidatePath` to drop its copies (withColoPurge).
  const dynamicRoutes = [];
  for (const route of routesManifest.dynamicRoutes ?? []) {
    const dynPrerender = prerender.dynamicRoutes?.[route.page];
    const appEntry = selectAppPageEntry(route.page, appPaths);
    const keys =
      dynPrerender?.fallback === null && appEntry
        ? routeCachePrefix(appEntry)
        : null;
    dynamicRoutes.push({
      regex: route.regex,
      ...(keys && appEntry.endsWith("/route")
        ? { prefix: null, handler: keys }
        : { prefix: keys }),
    });
  }

  return { staticRoutes, nonPrerenderedStatic, dynamicRoutes };
}

// The build's id and route-cache key map, for the edge Worker
// (cloudflare/edge.ts) and colo-cache purge: the page cache's addresses carry
// both, and the edge Worker has no OpenNext to ask.
writeFileSync(
  ".open-next/build.json",
  JSON.stringify({
    buildId: readFileSync(join(assetsDir, "BUILD_ID"), "utf8").trim(),
    routeCache: buildRouteCacheManifest(),
  }),
);
