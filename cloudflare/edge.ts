// The Worker every request reaches first: `gitdiagram-edge`
// (wrangler.edge.jsonc), on gitdiagram.com's routes with the static files.
//
// It exists for one thing: a new isolate of it answers as fast as a warm one.
// It is about 20 KB with no Node compatibility, Durable Objects or
// containers, where the site's Worker behind it (`gitdiagram`,
// cloudflare/worker.ts: OpenNext's routing layer, the containers, the
// Durable Objects, 0.3 MB) takes about 70 ms longer from a new isolate than
// from a warm one, and a third of all requests are some isolate's first.
//
// So it answers the commonest requests itself and passes everything else on
// untouched, over a service binding, to the site's Worker, which is complete
// without it (the routes can be pointed back at `gitdiagram` at any time):
// - a cached page this location holds or Workers KV holds (`answerFromCopy`),
//   pre-compressed, after the firewall's rules, with next.config.js's headers
//   and 304s;
// - `/browse` HTML + App Router RSC navigations and cacheable APIs (colo Cache
//   API -> global KV -> warm placed `gitdiagram-server`);
// - a page miss, with one hop to the placed server (`gitdiagram-server`);
// - the first-party PostHog reverse proxy (`/phx9a/*`);
// - the calls every page makes (`/api/sponsor`, `/api/analytics-context`,
//   anonymous `POST /api/credentials`).
// It also refuses what the firewall refuses outright (a blocked crawler, a
// scanner's path) and counts known crawlers on the pages it answers. A
// request the Next.js proxy would answer or rewrite itself (a Markdown twin,
// a mixed-case address) is the site's Worker's.
//
// Not part of the Vercel build; wrangler bundles it. The root tsconfig skips
// this folder: .open-next only exists after a build.

// The build's id and next.config.js headers for every path
// (scripts/cf-asset-headers.mjs).
import build from "../.open-next/build.json";
import siteHeaders from "../.open-next/site-headers.json";
import { createEdgeHandler, type EdgeBuildInfo } from "./edge-handler";

const edge = createEdgeHandler(
  build as EdgeBuildInfo,
  siteHeaders as Record<string, string>,
);

export default edge;
