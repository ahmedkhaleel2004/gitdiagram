import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

// scripts/cf-warm.mjs, run against a local server standing in for an origin
// that is not the site (a preview, or a typo).
const run = promisify(execFile);
const script = join(__dirname, "../../scripts/cf-warm.mjs");

describe("scripts/cf-warm.mjs", () => {
  let server: Server;
  let origin = "";
  let home = "";
  const seen: Array<{ url: string; headers: IncomingHttpHeaders }> = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push({ url: request.url ?? "", headers: request.headers });
      // What Next does with an RSC request whose `_rsc` is wrong or missing.
      if (request.headers.rsc === "1") {
        response.writeHead(307, { location: "/browse?_rsc=x" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html></html>");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    // Production's secret where the script looks for it by default.
    home = mkdtempSync(join(tmpdir(), "cf-warm-"));
    mkdirSync(join(home, ".config/gitdiagram/cloudflare"), { recursive: true });
    writeFileSync(
      join(home, ".config/gitdiagram/cloudflare/production.env.json"),
      JSON.stringify({ CRON_SECRET: "production-secret" }),
    );
  });

  afterAll(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });

  const warm = (env: Record<string, string>) =>
    run(
      process.execPath,
      [script, "--origin", origin, "--repos", "0", "--max-seconds", "15"],
      {
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH ?? "",
          HOME: home,
          ...env,
        },
        timeout: 30_000,
      },
    );

  it("never sends production's secret to another origin", async () => {
    seen.length = 0;
    const { stdout } = await warm({ CRON_SECRET: "production-secret" });
    expect(seen.length).toBeGreaterThan(10);
    for (const { headers } of seen)
      expect(headers["x-gitdiagram-warm"]).toBeUndefined();
    expect(stdout).toContain("No warm-up secret for");
  });

  it("sends a secret given for this run", async () => {
    seen.length = 0;
    await warm({ CF_WARM_SECRET: "preview-secret" });
    for (const { headers } of seen)
      expect(headers["x-gitdiagram-warm"]).toBe("preview-secret");
  });

  it("stops looking for repositories to warm when its time is up", async () => {
    seen.length = 0;
    // Every page of the browse index takes 20 s.
    const slowIndex = `
      const { fetch, Date: { now } } = globalThis;
      let late = 0;
      Date.now = () => now() + late;
      globalThis.fetch = (url, init) => {
        if (/browse-index\\?(.*&)?page=/.test(url)) late += 20_000;
        return fetch(url, init);
      };`;
    await run(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(slowIndex)}`,
        script,
        ...["--origin", origin, "--repos", "100", "--max-seconds", "30"],
      ],
      { env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: home } },
    );
    const pages = seen.filter(({ url }) => /browse-index\?.*page=/.test(url));
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.length).toBeLessThanOrEqual(6);
  });

  it("asks for RSC with Next's `_rsc`, and counts a redirect as not warmed", async () => {
    seen.length = 0;
    const { stdout } = await warm({});
    const rsc = seen.filter(({ headers }) => headers.rsc === "1");
    expect(rsc.length).toBeGreaterThan(0);
    for (const { url } of rsc)
      expect(new URL(url, origin).searchParams.get("_rsc")).toMatch(
        /^[A-Za-z0-9_-]{16}$/,
      );
    expect(stdout).toMatch(/Not warmed: .*\/browse/);
  });
});
