import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const script = join(__dirname, "../../scripts/cf-usage.mjs");

/**
 * Runs scripts/cf-usage.mjs with `rows` for Cloudflare's analytics (none for a
 * dataset not named). The datasets in `down` answer with an error page.
 */
function usage(
  args: string[],
  { rows = {}, down = [] }: { rows?: object; down?: string[] },
) {
  const cloudflare = `
    globalThis.fetch = async (url, init) => {
      if (!String(url).endsWith("/graphql"))
        return Response.json({ success: true, result: [] });
      const [, name] = /accountTag:"[^"]*"\\}\\)\\{(\\w+)/.exec(JSON.parse(init.body).query);
      if (${JSON.stringify(down)}.includes(name))
        return new Response("<html>Bad gateway</html>", { status: 502 });
      const rows = ${JSON.stringify(rows)}[name] ?? [];
      return Response.json({ data: { viewer: { accounts: [{ [name]: rows }] } } });
    };`;
  return spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(cloudflare)}`,
      script,
      ...args,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, CLOUDFLARE_API_TOKEN: "none" },
    },
  );
}

describe("scripts/cf-usage.mjs", () => {
  it("passes under the ceiling when everything could be read", () => {
    expect(usage(["--fail-above", "150"], {}).status).toBe(0);
  });

  it.each([
    "workersInvocationsAdaptive",
    "containersUsageAdaptiveGroups",
    "r2OperationsAdaptiveGroups",
  ])("does not pass the cost watch when %s cannot be read", (name) => {
    const { status, stdout } = usage(["--fail-above", "150"], { down: [name] });
    expect(status).toBe(2);
    expect(stdout).toContain(`${name}: no data (502)`);
  });

  it("leaves a branch preview out of the site's cost", () => {
    const worker = (scriptName: string, requests: number) => ({
      sum: { requests, cpuTimeUs: requests * 1000 },
      dimensions: { scriptName },
    });
    const { stdout } = usage(["--site", "--json"], {
      rows: {
        workersInvocationsAdaptive: [
          worker("gitdiagram-edge", 100),
          worker("gitdiagram-server", 40),
          worker("gitdiagram-preview-edge", 7),
          worker("gitdiagram-preview", 7),
          worker("gitdiagram-preview-server", 7),
        ],
      },
    });
    expect(JSON.parse(stdout).window.totals).toMatchObject({
      workerRequests: 100,
      workerCpuMs: 140,
    });
  });
});
