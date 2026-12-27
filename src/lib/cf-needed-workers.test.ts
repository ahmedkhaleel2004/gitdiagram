import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { workersNeeded } from "../../scripts/cf-needed-workers.mjs";

const root = join(__dirname, "../..");
const CONFIGS = [
  "wrangler.jsonc",
  "wrangler.edge.jsonc",
  "wrangler.server.jsonc",
  "wrangler.server-local.jsonc",
];

describe("the Workers a deploy needs to exist already", () => {
  it("are those whose classes the site binds but does not ship", () => {
    const texts = CONFIGS.map((file) => readFileSync(join(root, file), "utf8"));
    expect(workersNeeded(texts).sort()).toEqual([
      "gitdiagram-browse-search",
      "gitdiagram-state",
    ]);
    const own = readFileSync(
      join(root, "workers/browse-search/wrangler.jsonc"),
      "utf8",
    );
    expect(workersNeeded([...texts, own])).toEqual(["gitdiagram-state"]);
  });

  it("stop the deploy script before it builds or uploads anything", () => {
    // Stands in for bunx: one Worker is missing; every call is written down.
    const bin = mkdtempSync(join(tmpdir(), "needed-workers-"));
    const calls = join(bin, "calls");
    for (const tool of ["bunx", "docker", "bun"]) {
      writeFileSync(
        join(bin, tool),
        `#!/bin/sh\necho "${tool} $*" >> "${calls}"\ncase "$*" in *gitdiagram-browse-search*) echo "This Worker does not exist" >&2; exit 1;; esac\n`,
      );
      chmodSync(join(bin, tool), 0o755);
    }
    const deploy = spawnSync("bash", ["scripts/cf-deploy.sh"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CI: "1",
        CLOUDFLARE_API_TOKEN: "none",
        CF_FRONT_CONFIG: "",
      },
    });
    expect(deploy.status).toBe(1);
    expect(deploy.stderr).toContain(
      'The Worker "gitdiagram-browse-search" is needed by this deploy',
    );
    const made = readFileSync(calls, "utf8").trim().split("\n");
    expect(made.length).toBeGreaterThan(0);
    for (const call of made)
      expect(call).toMatch(/^bunx wrangler deployments status --name /);
  });
});
