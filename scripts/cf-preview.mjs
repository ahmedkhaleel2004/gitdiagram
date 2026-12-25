#!/usr/bin/env node
// A branch preview on Cloudflare: the whole site, built from this checkout,
// on its own five Workers (`gitdiagram-preview-edge`, `gitdiagram-preview`,
// `gitdiagram-preview-server`, `-server-local`, `-browse-search`) and its own page cache
// bucket, reading the live diagrams and videos. It answers at one hostname
// behind Cloudflare Access (default gd.ahmedkhaleel.com, PREVIEW_HOST).
//
//   node scripts/cf-preview.mjs config    write the five wrangler.preview*.jsonc
//   node scripts/cf-preview.mjs deploy    build, then deploy
//   node scripts/cf-preview.mjs deploy --skip-build
//   node scripts/cf-preview.mjs unroute   give the hostname back to its origin
//
// Unlike staging (scripts/cf-staging.mjs) it reads production storage, so it
// is made to never change it on its own: no crons but the one-minute warm-up
// (no browse-index drain, payment sweep, panels or hub builds), no render
// containers, VIDEO_PRUNE=off, IndexNow and PostHog visit counting off, a test-mode Stripe
// key, its own CRON_SECRET and rate-limit counters. Its settings are
// production's (CF_ENV_FILE, default production.env.json) with those changes,
// written to ~/.config/gitdiagram/preview/env.json (never printed).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "gitdiagram-preview";
const ACCOUNT = "8a4f309f2639721dc9f4f0d1790fd6d5";
const HOST = process.env.PREVIEW_HOST ?? "gd.ahmedkhaleel.com";
const ZONE = HOST.split(".").slice(-2).join(".");
const ORIGIN = `https://${HOST}`;
const CACHE_BUCKET = `${NAME}-next-cache`;
const LAYOUT_BUCKET = `${NAME}-layouts`;
const PAGE_CACHE_KV_TITLE = `${NAME}-page-cache`;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const configDir = join(homedir(), ".config/gitdiagram");
const productionFile =
  process.env.CF_ENV_FILE ?? join(configDir, "cloudflare/production.env.json");
const stagingFile = join(configDir, "staging/env.json");
const envFile = join(configDir, "preview/env.json");

function readJsonc(path) {
  const text = readFileSync(path, "utf8").replace(
    /("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_, string) => string ?? "",
  );
  return JSON.parse(text.replace(/,(\s*[}\]])/g, "$1"));
}

const previewName = (name) => name.replace(/^gitdiagram/, NAME);

const CONFIGS = {
  "wrangler.jsonc": "wrangler.preview.jsonc",
  "wrangler.server.jsonc": "wrangler.preview-server.jsonc",
  "wrangler.server-local.jsonc": "wrangler.preview-server-local.jsonc",
  "wrangler.edge.jsonc": "wrangler.preview-edge.jsonc",
  "workers/browse-search/wrangler.jsonc":
    "wrangler.preview-browse-search.jsonc",
};

function previewConfig(file, { kvId } = {}) {
  const base = readJsonc(join(root, file));
  const front = file === "wrangler.jsonc";
  const config = {
    ...base,
    name: previewName(base.name),
    main: join(dirname(file), base.main),
  };
  delete config.routes;
  delete config.send_email;
  delete config.tail_consumers;
  config.workers_dev = false;
  config.vars = {
    ...base.vars,
    SITE_ORIGIN: ORIGIN,
    PREVIEW_READ_ONLY: "1",
    ...(base.vars && "INDEXNOW_ENABLED" in base.vars
      ? { INDEXNOW_ENABLED: "" }
      : {}),
  };
  if (base.services)
    config.services = base.services.map((service) => ({
      ...service,
      service: previewName(service.service),
    }));
  if (base.r2_buckets)
    config.r2_buckets = base.r2_buckets.map((bucket) =>
      bucket.binding === "NEXT_INC_CACHE_R2_BUCKET"
        ? { ...bucket, bucket_name: CACHE_BUCKET }
        : bucket.binding === "BROWSE_INDEX"
          ? // As BROWSE_INDEX_BUCKET below.
            { ...bucket, bucket_name: LAYOUT_BUCKET }
          : bucket,
    );
  if (base.kv_namespaces)
    config.kv_namespaces = base.kv_namespaces.map((namespace) =>
      namespace.binding === "PAGE_CACHE_KV"
        ? {
            ...namespace,
            id:
              kvId ??
              process.env.PREVIEW_KV_ID ??
              "REPLACE_WITH_PREVIEW_PAGE_CACHE_KV_ID",
          }
        : namespace,
    );
  if (base.durable_objects)
    config.durable_objects = {
      bindings: base.durable_objects.bindings.map((binding) =>
        binding.script_name && binding.name !== "RUNTIME_STATE"
          ? { ...binding, script_name: previewName(binding.script_name) }
          : binding,
      ),
    };
  if (base.ratelimits)
    config.ratelimits = base.ratelimits.map((limit) => ({
      ...limit,
      namespace_id: String(Number(limit.namespace_id) + 2000),
    }));
  if (front) {
    // The one-minute warm-up only: every other cron changes live data.
    config.triggers = { crons: ["* * * * *"] };
    delete config.containers;
  }
  return config;
}

function writeConfigs(options = {}) {
  for (const [file, out] of Object.entries(CONFIGS)) {
    writeFileSync(
      join(root, out),
      `${JSON.stringify(previewConfig(file, options), null, 2)}\n`,
    );
    console.log(`wrote ${out}`);
  }
}

async function cfApi(env, method, path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const answer = await response.json();
  if (!answer.success)
    throw new Error(`${method} ${path}: ${JSON.stringify(answer.errors)}`);
  return answer.result;
}

/** Ensures the preview has its own KV namespace, separate from production's. */
async function ensurePreviewKvNamespace(env) {
  if (process.env.PREVIEW_KV_ID) return process.env.PREVIEW_KV_ID;
  for (let page = 1; page <= 10; page += 1) {
    const list = await cfApi(
      env,
      "GET",
      `/accounts/${ACCOUNT}/storage/kv/namespaces?per_page=100&page=${page}`,
    );
    const existing = list.find((ns) => ns.title === PAGE_CACHE_KV_TITLE);
    if (existing?.id) return existing.id;
    if (list.length < 100) break;
  }
  const created = await cfApi(
    env,
    "POST",
    `/accounts/${ACCOUNT}/storage/kv/namespaces`,
    { title: PAGE_CACHE_KV_TITLE },
  );
  console.log(`created KV namespace ${PAGE_CACHE_KV_TITLE} (${created.id})`);
  return created.id;
}

/** Production's settings with the preview's changes; values never printed. */
function writeSettings() {
  const settings = JSON.parse(readFileSync(productionFile, "utf8"));
  const staging = existsSync(stagingFile)
    ? JSON.parse(readFileSync(stagingFile, "utf8"))
    : {};
  if (!/^sk_test_/.test(staging.STRIPE_SECRET_KEY ?? ""))
    throw new Error(`No test-mode Stripe key in ${stagingFile}.`);
  const previous = existsSync(envFile)
    ? JSON.parse(readFileSync(envFile, "utf8"))
    : {};
  settings.STRIPE_SECRET_KEY = staging.STRIPE_SECRET_KEY;
  settings.CRON_SECRET =
    previous.CRON_SECRET && previous.CRON_SECRET !== settings.CRON_SECRET
      ? previous.CRON_SECRET
      : randomBytes(32).toString("hex");
  settings.VIDEO_PRUNE = "off";
  // Drawn-ahead diagram layouts: its own bucket, and no asking for missing
  // ones (no containers here, and the ask marks live Redis).
  settings.DIAGRAM_LAYOUT_BUCKET = LAYOUT_BUCKET;
  settings.DIAGRAM_LAYOUT_ASK = "off";
  // Its own copy of the browse index (seeded by hand from the live one).
  settings.BROWSE_INDEX_BUCKET = LAYOUT_BUCKET;
  delete settings.INDEXNOW_KEY;
  // No visits counted from here; the read-only key stays (Advertise's
  // audience figures are read with it).
  delete settings.NEXT_PUBLIC_POSTHOG_KEY;
  mkdirSync(dirname(envFile), { recursive: true, mode: 0o700 });
  writeFileSync(envFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
}

function wranglerEnv() {
  const tokenFile = join(configDir, "cloudflare-api-token");
  const token =
    process.env.CLOUDFLARE_API_TOKEN ?? readFileSync(tokenFile, "utf8").trim();
  return {
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    CLOUDFLARE_API_TOKEN: token,
    XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "wrangler-")),
  };
}

function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const [action, ...flags] = process.argv.slice(2);

if (action === "config") {
  writeConfigs();
} else if (action === "deploy") {
  writeSettings();
  const env = wranglerEnv();
  const kvId = await ensurePreviewKvNamespace(env);
  writeConfigs({ kvId });
  const quiet = (args) =>
    spawnSync("bunx", ["wrangler", ...args], {
      cwd: root,
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
  // Its own page cache and diagram layouts, so the live ones are never touched.
  for (const bucket of [CACHE_BUCKET, LAYOUT_BUCKET])
    if (!quiet(["r2", "bucket", "info", bucket]).stdout?.includes(bucket))
      run("bunx", ["wrangler", "r2", "bucket", "create", bucket], env);
  const [front, server, serverLocal, edge, browse] = Object.values(CONFIGS);
  // The servers bind its class, so it goes first.
  run("bunx", ["wrangler", "deploy", "-c", browse], env);
  let skipBuild = flags.includes("--skip-build");
  if (quiet(["deployments", "status", "-c", server]).status !== 0) {
    // The very first deploy: the servers bind Durable Objects the front
    // exports, and the front binds the servers, so the front goes up once
    // without its server bindings.
    if (!skipBuild)
      run("bash", ["scripts/cf-build.sh"], { CF_ENV_FILE: envFile });
    skipBuild = true;
    const bootstrap = "wrangler.preview-bootstrap.jsonc";
    const config = previewConfig("wrangler.jsonc", { kvId });
    config.services = config.services.filter(
      (service) => !/-server/.test(service.service),
    );
    writeFileSync(join(root, bootstrap), JSON.stringify(config, null, 2));
    run("bunx", ["wrangler", "deploy", "-c", bootstrap], {
      ...env,
      OPEN_NEXT_DEPLOY: "true",
    });
  }
  run(
    "bash",
    [
      "scripts/cf-deploy.sh",
      "--secrets",
      ...(skipBuild ? ["--skip-build"] : []),
    ],
    {
      ...env,
      CF_ENV_FILE: envFile,
      CF_FRONT_CONFIG: front,
      CF_SERVER_CONFIGS: `${server} ${serverLocal}`,
      CF_EDGE_CONFIG: edge,
      CF_EDGE_ROUTES: `--zone ${ZONE} ${HOST}/*`,
      CF_NO_CONTAINERS: "1",
      CF_SKIP_WARM: "1",
    },
  );
  console.log(`deployed ${ORIGIN}`);
} else if (action === "unroute") {
  const env = wranglerEnv();
  const [zone] = await cfApi(env, "GET", `/zones?name=${ZONE}`);
  const routes = await cfApi(env, "GET", `/zones/${zone.id}/workers/routes`);
  for (const route of routes)
    if (route.pattern === `${HOST}/*`) {
      await cfApi(
        env,
        "DELETE",
        `/zones/${zone.id}/workers/routes/${route.id}`,
      );
      console.log(`${route.pattern} goes to its origin again`);
    }
} else {
  console.error("usage: node scripts/cf-preview.mjs config|deploy|unroute");
  process.exit(1);
}
