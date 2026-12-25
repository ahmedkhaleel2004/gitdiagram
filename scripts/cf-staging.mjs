#!/usr/bin/env node
// A full copy of the site on Cloudflare for testing the video pipeline away
// from the live one: Workers `gitdiagram-staging` (cloudflare/staging.ts, the
// site's entry Worker plus operator-only hooks to stop and kill containers),
// `gitdiagram-staging-server`, `-server-local` and `-browse-search`, its own render containers,
// its own R2 bucket and Redis, Stripe in test mode.
//
//   node scripts/cf-staging.mjs config    write the four wrangler.staging*.jsonc
//   node scripts/cf-staging.mjs deploy    build, then deploy (needs Docker)
//   node scripts/cf-staging.mjs deploy --skip-build
//   node scripts/cf-staging.mjs destroy   delete the Worker and its containers
//
// Its settings come from STAGING_ENV_FILE (default
// ~/.config/gitdiagram/staging/env.json): the production names (see
// scripts/cf-secrets.mjs) with R2_*_BUCKET, UPSTASH_REDIS_REST_*,
// STRIPE_SECRET_KEY (sk_test_…) and CRON_SECRET pointing somewhere safe.
// Redis: any Upstash-style REST endpoint the Workers can reach. What was used
// on 2026-10-02: `redis:7-alpine` and `hiett/serverless-redis-http` in Docker
// on a server, behind its HTTPS reverse proxy under an unguessable path, with
// SRH_TOKEN as UPSTASH_REDIS_REST_TOKEN. The bucket is `gitdiagram-staging`
// (copy a few `video/v1/<owner>/<repo>/` folders into it to have videos).
// The script refuses to deploy with the production bucket, Redis or a live
// Stripe key. Optional overrides for experiments: STAGING_RENDER_INSTANCE
// (JSON instance_type), STAGING_GENERATE_INSTANCE, STAGING_VARS (JSON).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "gitdiagram-staging";
const ACCOUNT = "8a4f309f2639721dc9f4f0d1790fd6d5";
const ORIGIN = `https://${NAME}.gitdiagram-presence.workers.dev`;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** wrangler.jsonc as an object: comments and trailing commas removed. */
function readJsonc(path) {
  const text = readFileSync(path, "utf8").replace(
    /("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_, string) => string ?? "",
  );
  return JSON.parse(text.replace(/,(\s*[}\]])/g, "$1"));
}
const envFile =
  process.env.STAGING_ENV_FILE ??
  join(homedir(), ".config/gitdiagram/staging/env.json");
const productionFile = join(
  homedir(),
  ".config/gitdiagram/cloudflare/production.env.json",
);

const parse = (name) =>
  process.env[name] ? JSON.parse(process.env[name]) : undefined;

/** The live Workers' names, as staging's. */
const stagingName = (name) => name.replace(/^gitdiagram/, NAME);

const CONFIGS = {
  "wrangler.jsonc": "wrangler.staging.jsonc",
  "wrangler.server.jsonc": "wrangler.staging-server.jsonc",
  "wrangler.server-local.jsonc": "wrangler.staging-server-local.jsonc",
  "workers/browse-search/wrangler.jsonc":
    "wrangler.staging-browse-search.jsonc",
};

/**
 * One of the site's Worker configs (the entry Worker, the two servers behind
 * it and the browse search they ask), turned into staging's: its own names, no routes, no
 * error Tail Worker, every log line kept, and bindings that point at staging's
 * Workers and bucket instead of the live ones.
 */
function stagingConfig(file) {
  const base = readJsonc(join(root, file));
  const front = file === "wrangler.jsonc";
  const rest = {
    ...base,
    name: stagingName(base.name),
    main: join(dirname(file), base.main),
  };
  delete rest.routes;
  delete rest.send_email;
  delete rest.tail_consumers;
  if (process.env.STAGING_KV_ID && base.kv_namespaces) {
    rest.kv_namespaces = base.kv_namespaces.map((namespace) =>
      namespace.binding === "PAGE_CACHE_KV"
        ? { ...namespace, id: process.env.STAGING_KV_ID }
        : namespace,
    );
  } else {
    delete rest.kv_namespaces;
  }
  const [render, generate] = base.containers ?? [];
  return {
    ...rest,
    ...(front ? { main: "cloudflare/staging.ts" } : {}),
    observability: { enabled: true, head_sampling_rate: 1 },
    vars: {
      ...base.vars,
      INDEXNOW_ENABLED: "",
      SITE_ORIGIN: ORIGIN,
      ...(front ? parse("STAGING_VARS") : {}),
    },
    services: base.services?.map((service) => ({
      ...service,
      service: stagingName(service.service),
    })),
    r2_buckets: base.r2_buckets?.map((bucket) => ({
      ...bucket,
      bucket_name: "gitdiagram-staging",
    })),
    durable_objects: base.durable_objects && {
      bindings: base.durable_objects.bindings
        .filter((binding) => binding.name !== "RUNTIME_STATE")
        .map((binding) => ({
          ...binding,
          ...(binding.script_name
            ? { script_name: stagingName(binding.script_name) }
            : {}),
        })),
    },
    ...(front
      ? {
          // The payments sweep, and the five-minute one that also warms new
          // container images (its own chore, the browse index, is harmless
          // here).
          triggers: { crons: ["*/5 * * * *", "*/15 * * * *"] },
          containers: [
            {
              ...render,
              instance_type:
                parse("STAGING_RENDER_INSTANCE") ?? render.instance_type,
            },
            {
              ...generate,
              instance_type:
                parse("STAGING_GENERATE_INSTANCE") ?? generate.instance_type,
            },
          ],
        }
      : {}),
    // Counted apart from the live site's limits (the servers have one too).
    ...(base.ratelimits
      ? {
          ratelimits: base.ratelimits.map((limit) => ({
            ...limit,
            namespace_id: String(Number(limit.namespace_id) + 1000),
          })),
        }
      : {}),
  };
}

function checkedSecrets() {
  if (!existsSync(envFile))
    throw new Error(`No staging settings at ${envFile}`);
  const staging = JSON.parse(readFileSync(envFile, "utf8"));
  const production = existsSync(productionFile)
    ? JSON.parse(readFileSync(productionFile, "utf8"))
    : {};
  for (const name of [
    "R2_PUBLIC_BUCKET",
    "R2_PRIVATE_BUCKET",
    "UPSTASH_REDIS_REST_URL",
    "CRON_SECRET",
  ])
    if (!staging[name] || staging[name] === production[name])
      throw new Error(`${name} must be set and differ from production's.`);
  if (staging.STRIPE_SECRET_KEY && !/^sk_test_/.test(staging.STRIPE_SECRET_KEY))
    throw new Error("STRIPE_SECRET_KEY must be a test-mode key (sk_test_…).");
  return staging;
}

function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function wranglerEnv() {
  const tokenFile = join(homedir(), ".config/gitdiagram/cloudflare-api-token");
  const token =
    process.env.CLOUDFLARE_API_TOKEN ??
    (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");
  return {
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    ...(token
      ? {
          CLOUDFLARE_API_TOKEN: token,
          // See scripts/cf-deploy.sh: a stored login must not shadow the token.
          XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "wrangler-")),
        }
      : {}),
  };
}

const [action, ...flags] = process.argv.slice(2);

if (action === "config" || action === "deploy") {
  for (const [file, out] of Object.entries(CONFIGS)) {
    writeFileSync(
      join(root, out),
      `${JSON.stringify(stagingConfig(file), null, 2)}\n`,
    );
    console.log(`wrote ${out}`);
  }
}
if (action === "deploy") {
  checkedSecrets();
  const [front, server, serverLocal, browse] = Object.values(CONFIGS);
  const servers = [server, serverLocal];
  const skipBuild = flags.includes("--skip-build");
  const env = wranglerEnv();
  const exists = (config) =>
    spawnSync("bunx", ["wrangler", "deployments", "status", "-c", config], {
      cwd: root,
      env: { ...process.env, ...env },
    }).status === 0;
  // The servers bind its class, so it goes first.
  run("bunx", ["wrangler", "deploy", "-c", browse], env);
  if (!exists(servers[0])) {
    // The very first deploy. The servers bind Durable Objects the entry
    // Worker exports, and the entry Worker binds the servers, so neither can
    // go first as it is: the entry Worker goes up once without its two
    // server bindings.
    if (!skipBuild)
      run("bash", ["scripts/cf-build.sh"], { CF_ENV_FILE: envFile });
    const bootstrap = "wrangler.staging-bootstrap.jsonc";
    const config = stagingConfig("wrangler.jsonc");
    config.services = config.services.filter(
      (service) => !/-server/.test(service.service),
    );
    writeFileSync(join(root, bootstrap), JSON.stringify(config, null, 2));
    run(
      "node",
      [
        "scripts/cf-container-image.mjs",
        "--from",
        bootstrap,
        "--config",
        bootstrap,
      ],
      env,
    );
    run("bunx", ["wrangler", "deploy", "-c", bootstrap], {
      ...env,
      OPEN_NEXT_DEPLOY: "true",
    });
    flags.push("--skip-build");
  }
  // The live site's own deploy script, pointed at staging's three configs
  // and settings: the same build, the same content-named container image,
  // the same order (servers staged, then the entry Worker).
  run(
    "bash",
    [
      "scripts/cf-deploy.sh",
      "--secrets",
      ...(flags.includes("--skip-build") ? ["--skip-build"] : []),
    ],
    {
      CF_ENV_FILE: envFile,
      CF_FRONT_CONFIG: front,
      CF_SERVER_CONFIGS: servers.join(" "),
      CF_SKIP_CACHE_POPULATE: "1",
    },
  );
  console.log(`deployed ${ORIGIN}`);
} else if (action === "destroy") {
  const env = wranglerEnv();
  // The entry Worker first: the servers are bound to it and it to them.
  for (const config of Object.values(CONFIGS))
    run("bunx", ["wrangler", "delete", "-c", config, "--force"], env);
  // Their container applications outlive the Workers.
  const listed = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/containers/applications`,
    { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } },
  ).then((response) => response.json());
  const applications = listed.result ?? [];
  for (const application of applications)
    if (application.name?.startsWith(`${NAME}-`))
      spawnSync("bunx", ["wrangler", "containers", "delete", application.id], {
        cwd: root,
        input: "y\n",
        stdio: ["pipe", "inherit", "inherit"],
        env: { ...process.env, ...env },
      });
  console.log("Staging's Workers and container applications are deleted.");
} else if (action !== "config") {
  console.error("usage: node scripts/cf-staging.mjs config|deploy|destroy");
  process.exit(1);
}
