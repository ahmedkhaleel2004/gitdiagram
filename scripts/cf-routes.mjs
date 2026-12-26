#!/usr/bin/env node
// Points the site's routes at a Worker.
//
//   node scripts/cf-routes.mjs <worker> [--zone gitdiagram.com] [pattern...]
//
// The routes (gitdiagram.com/* and www.gitdiagram.com/*) belong to
// `gitdiagram-edge`, the small Worker in front of the site's
// (wrangler.edge.jsonc); scripts/cf-deploy.sh runs this after uploading it.
// A route can be served by one Worker at a time and `wrangler deploy` will
// not take one from another Worker, so they are moved here, each in one API
// call (no moment without a Worker). `node scripts/cf-routes.mjs gitdiagram`
// takes the edge Worker out of the path: the site's Worker is complete
// without it.
//
// Needs CLOUDFLARE_API_TOKEN or ~/.config/gitdiagram/cloudflare-api-token.
import { cfApi } from "./cf-api.mjs";

const args = process.argv.slice(2);
const zoneFlag = args.indexOf("--zone");
const zoneName = zoneFlag >= 0 ? args.splice(zoneFlag, 2)[1] : "gitdiagram.com";
const [worker, ...given] = args;
if (!worker) {
  console.error(
    "usage: node scripts/cf-routes.mjs <worker> [--zone name] [pattern...]",
  );
  process.exit(2);
}
const patterns = given.length ? given : [`${zoneName}/*`, `www.${zoneName}/*`];

const [zone] = await cfApi(
  "GET",
  `/zones?name=${encodeURIComponent(zoneName)}`,
);
if (!zone) throw new Error(`No zone named ${zoneName}`);
const routes = await cfApi("GET", `/zones/${zone.id}/workers/routes`);
for (const pattern of patterns) {
  const route = routes.find((candidate) => candidate.pattern === pattern);
  if (route?.script === worker) {
    console.log(`${pattern} is served by ${worker}`);
  } else if (route) {
    await cfApi("PUT", `/zones/${zone.id}/workers/routes/${route.id}`, {
      pattern,
      script: worker,
    });
    console.log(`${pattern}: ${route.script} -> ${worker}`);
  } else {
    await cfApi("POST", `/zones/${zone.id}/workers/routes`, {
      pattern,
      script: worker,
    });
    console.log(`${pattern}: new route to ${worker}`);
  }
}
