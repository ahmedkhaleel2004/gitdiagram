import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const dirs: string[] = [];

/**
 * Runs the deploy script in a folder of its own, already built, with a stand-in
 * for wrangler: asked what is live of the placed server, it fails with `said`.
 */
function deploy(said: string) {
  const dir = mkdtempSync(join(tmpdir(), "cf-deploy-"));
  dirs.push(dir);
  for (const path of ["scripts", "bin", ".open-next/assets/_next/static"])
    mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, ".open-next/assets/BUILD_ID"), "build");
  writeFileSync(join(dir, ".open-next/assets/_next/static/a.js"), "");
  for (const file of [
    "scripts/cf-deploy.sh",
    "scripts/cf-page-cache-kv.mjs",
    "scripts/cf-needed-workers.mjs",
    "wrangler.jsonc",
    "wrangler.server.jsonc",
    "wrangler.server-local.jsonc",
  ])
    copyFileSync(join(root, file), join(dir, file));
  writeFileSync(join(dir, "said"), said);
  writeFileSync(
    join(dir, "bin/bunx"),
    `#!/bin/sh
echo "$*" >> "${dir}/calls"
case "$*" in
  "wrangler deployments status -c wrangler.server.jsonc"*) cat "${dir}/said" >&2; exit 1;;
  "wrangler deployments status"*) echo '{"versions":[{"version_id":"aaaa-1","percentage":100}]}';;
  "wrangler versions upload"*) echo "Worker Version ID: bbbb-2";;
  "wrangler deploy "*) echo "Current Version ID: bbbb-2";;
esac
`,
  );
  chmodSync(join(dir, "bin/bunx"), 0o755);
  const { status, stderr } = spawnSync(
    "bash",
    [join(dir, "scripts/cf-deploy.sh"), "--skip-build"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        CI: "1",
        CLOUDFLARE_API_TOKEN: "none",
        CF_FRONT_CONFIG: "wrangler.jsonc",
        CF_SERVER_CONFIGS: "",
        CF_EDGE_CONFIG: "",
        CF_NO_CONTAINERS: "1",
        CF_SKIP_CACHE_POPULATE: "1",
        CF_STATIC_HISTORY: "",
        CF_WARM_ORIGIN: "",
      },
    },
  );
  const changes = readFileSync(join(dir, "calls"), "utf8")
    .split("\n")
    .filter((call) => /wrangler (deploy|versions) /.test(call));
  return { status, stderr, changes };
}

describe("scripts/cf-deploy.sh, asking which server is live", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  it("stops before it deploys anything when Cloudflare cannot say", () => {
    const { status, stderr, changes } = deploy(
      "Received a malformed response from the API\n-> 502 Bad Gateway\n",
    );
    expect(changes).toEqual([]);
    expect(status).toBe(1);
    expect(stderr).toContain("502 Bad Gateway");
    expect(stderr).toContain("nothing was deployed");
  });

  it("deploys a server that does not exist yet", () => {
    const { status, changes } = deploy(
      "This Worker does not exist on your account. [code: 10007]\n",
    );
    expect(status).toBe(0);
    expect(changes[0]).toMatch(/^wrangler deploy -c wrangler\.server\.jsonc /);
  });
});
