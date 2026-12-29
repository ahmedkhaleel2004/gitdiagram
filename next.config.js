import { diagramCarvingVersion as diagramCarvingVersionOf } from "./scripts/diagram-carving-version.mjs";
import { diagramLayoutVersion as diagramLayoutVersionOf } from "./scripts/diagram-layout-version.mjs";
import { diagramPictureVersion as diagramPictureVersionOf } from "./scripts/diagram-picture-version.mjs";
import { mermaidParts } from "./scripts/mermaid-parts.mjs";

const isDevelopment = process.env.NODE_ENV !== "production";

// The live-presence worker (workers/presence): every tab holds one socket to it.
const presenceOrigin = (() => {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_PRESENCE_URL ?? "");
    return /^wss?:$/.test(url.protocol) ? ` ${url.origin}` : "";
  } catch {
    return "";
  }
})();

// Defence in depth behind the diagram sanitization pipeline: if a DOMPurify
// bypass ever lands, `connect-src 'self'` still denies the injected code any
// way to phone home, and object/base/form rules deny the usual pivots.
//
// `script-src` keeps 'unsafe-inline' because Next.js emits inline bootstrap
// scripts; tightening it further requires nonces, which need a middleware that
// can stamp each response. PostHog and its recorder extensions are same-origin
// via the /phx9a rewrite, so they need no CSP exception.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  // Tailwind and Mermaid's themeCSS both inject style elements at runtime.
  "style-src 'self' 'unsafe-inline'",
  // blob: and data: carry the rendered SVG through the PNG export path.
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${presenceOrigin}`,
  "worker-src 'self' blob:",
  // Same-origin frames only: the explainer video stage (/video-engine).
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // Safari upgrades localhost assets to HTTPS too, which breaks HTTP dev servers.
  ...(isDevelopment ? [] : ["upgrade-insecure-requests"]),
].join("; ");

// The explainer stage renders model-written text, so it gets a stricter policy
// than the app: only same-origin script files run (no inline scripts or
// handlers), nothing can be fetched, and only our own pages may frame it.
const videoStagePolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join("; ");

// Explainer videos are rendered to MP4 in headless Chromium with ffmpeg.
// Chromium is the render container's own (VIDEO_RENDER_CHROME_PATH); ffmpeg
// ships a native binary that must stay out of the bundle and be traced into
// the routes that run it. The render route only mixes and joins with ffmpeg
// (segments and posters render through /api/video/render/segment), and it and
// the generate route never import the Chromium half (render.ts):
// scripts/check-video-render-tracing.mjs keeps it that way.
const ffmpegFiles = ["./node_modules/ffmpeg-static/ffmpeg"];

// IndexNow proves ownership with a key file at the site root: /<key>.txt is
// served by /api/indexnow-key (src/server/visibility/indexnow.ts).
const indexNowKey = process.env.INDEXNOW_KEY?.trim() ?? "";
const indexNowRewrites = /^[A-Za-z0-9-]{8,128}$/.test(indexNowKey)
  ? [{ source: `/${indexNowKey}.txt`, destination: "/api/indexnow-key" }]
  : [];

// The version of the code that lays diagrams out
// (scripts/diagram-layout-version.mjs): browsers and storage keep a layout
// for exactly one version.
const diagramLayoutVersion = diagramLayoutVersionOf(
  new URL("./", import.meta.url),
);

// The version of the code that weighs a diagram's carvings for its page
// (scripts/diagram-carving-version.mjs): storage keeps them, with the layout,
// for exactly one version.
const diagramCarvingVersion = diagramCarvingVersionOf(
  new URL("./", import.meta.url),
);

// The version of the code that draws README pictures
// (scripts/diagram-picture-version.mjs): storage keeps a picture for exactly
// one version.
const diagramPictureVersion = diagramPictureVersionOf(
  new URL("./", import.meta.url),
);

// What the Cloudflare Workers never run and yet would carry: libraries only a
// browser runs, which reach the server build because client components import
// them, and Chromium's driver, which runs in the render containers (a build
// of their own). Every new isolate of the server parses its whole script
// before it answers, so in the Workers build these are a stub that throws if
// it is ever loaded (src/lib/not-on-workers.ts). Browsers get the real ones.
const NOT_ON_WORKERS = "./src/lib/not-on-workers.ts";
const forWorkers = process.env.WORKERS_BUILD === "1";
const browserOnly = [
  "mermaid",
  ...mermaidParts(new URL("./", import.meta.url)),
  "posthog-js/full/no-external",
  "posthog-js/customizations",
];

/** @type {import("next").NextConfig} */
const config = {
  reactStrictMode: false,
  env: {
    NEXT_PUBLIC_DIAGRAM_LAYOUT_VERSION: diagramLayoutVersion,
    DIAGRAM_CARVING_VERSION: diagramCarvingVersion,
    DIAGRAM_PICTURE_VERSION: diagramPictureVersion,
  },
  serverExternalPackages: forWorkers
    ? ["ffmpeg-static"]
    : ["puppeteer-core", "ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/video/render": ffmpegFiles,
    "/api/video/render/segment": ffmpegFiles,
    "/api/video/generate": ffmpegFiles,
  },
  allowedDevOrigins: ["127.0.0.1"],
  ...(process.env.RAILWAY_DOCKER_BUILD === "1" ? { output: "standalone" } : {}),
  // A deploy checks types once, with the repo's own TypeScript after the build
  // (scripts/cf-build.sh), instead of in each of its two Next builds.
  typescript: { ignoreBuildErrors: process.env.NEXT_SKIP_TYPECHECK === "1" },
  transpilePackages: ["@aws-sdk/client-s3"],
  // A new git worktree starts from the newest build cache another checkout
  // on this machine has, instead of an empty one. Does nothing in CI or in
  // the main checkout.
  experimental: { turbopackSeedCacheFromWorktree: true },
  turbopack: {
    resolveAlias: {
      // Mermaid's ELK runs in a Web Worker in the browser, off the page's
      // own thread (src/features/diagram/elk-guarded.ts).
      "elkjs/lib/elk.bundled.js": {
        browser: "./src/features/diagram/elk-guarded.ts",
      },
      ...(forWorkers
        ? {
            ...Object.fromEntries(
              browserOnly.map((name) => [
                name,
                { browser: name, default: NOT_ON_WORKERS },
              ]),
            ),
            "puppeteer-core": NOT_ON_WORKERS,
          }
        : {}),
    },
  },
  async redirects() {
    return [
      // Crawlers and people guess /sitemap.xml; the index is at its own name.
      {
        source: "/sitemap.xml",
        destination: "/sitemap_index.xml",
        permanent: true,
      },
      {
        source: "/sponsor",
        destination: "/advertise",
        permanent: true,
      },
      // Two guides nobody found, merged into the one they repeated
      // (MERGED_SITUATION_SLUGS). Their Markdown twins first.
      ...[
        "review-an-unfamiliar-pull-request",
        "technical-interview-codebase-prep",
      ].flatMap((slug) => [
        ...[`/guides/${slug}.md`, `/guides/${slug}/llms.txt`].map((source) => ({
          source,
          destination: "/guides/understand-a-new-codebase.md",
          permanent: true,
        })),
        {
          source: `/guides/${slug}`,
          destination: "/guides/understand-a-new-codebase",
          permanent: true,
        },
      ]),
      // The video gallery moved from /watch to /videos.
      {
        source: "/:path(watch|video)",
        destination: "/videos",
        permanent: true,
      },
      {
        source: "/:username/:repo/twitter-image",
        destination: "/:username/:repo/opengraph-image",
        permanent: true,
      },
      // Support replacing github.com in a file, branch, issue or pull-request URL.
      {
        source:
          "/:username/:repo/:view(tree|blob|issues|pull|pulls|commit|commits|releases|actions)/:path*",
        destination: "/:username/:repo",
        permanent: false,
      },
    ];
  },
  async rewrites() {
    return [
      ...indexNowRewrites,
      // The sitemap shards' listed addresses. Google kept the Next.js paths
      // (/sitemap/N.xml) marked "Couldn't fetch" from a failed read on
      // 2026-10-11 and never fetched them again, though they answer 200;
      // these fresh names carry the same files (2026-11-11).
      {
        source: "/sitemap-:id(\\d+).xml",
        destination: "/sitemap/:id.xml",
      },
      // OpenAI's plugin portal proves the MCP server's domain with a token.
      {
        source: "/.well-known/openai-apps-challenge",
        destination: "/api/openai-apps-challenge",
      },
      {
        source: "/phx9a/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/phx9a/:path*",
        destination: "https://us.i.posthog.com/:path*",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/favicon.ico",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
      // The README badge for diagrams; GitHub's image proxy may keep it a day.
      {
        source: "/diagram-badge.svg",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
      // Sponsor logos sit in the first screen, so skip the revalidation round
      // trip on repeat visits. Give a changed logo a new file name.
      {
        source: "/sponsors/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
        ],
      },
      // Must follow the catch-all rule: later rules override the same header.
      {
        source: "/video-engine/:path*",
        headers: [
          { key: "Content-Security-Policy", value: videoStagePolicy },
          // Every reference carries `?v=${ENGINE_VERSION}` (enforced by test),
          // so browsers can reuse stage assets without 304 round trips on repeat views.
          {
            key: "Cache-Control",
            value: "public, max-age=3600, stale-while-revalidate=86400",
          },
        ],
      },
      // The diagram view chat apps show (scripts/build-mcp-app.mjs) loads
      // from their sandboxed frames, on other origins; module scripts need
      // CORS. The entry keeps its name, so it revalidates; chunks are hashed.
      {
        source: "/mcp-app/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Cache-Control", value: "no-cache" },
        ],
      },
      {
        source: "/mcp-app/chunks/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/video-engine/assets/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
    ];
  },
  // This is required to support PostHog trailing slash API requests
  skipTrailingSlashRedirect: true,
};

export default config;
