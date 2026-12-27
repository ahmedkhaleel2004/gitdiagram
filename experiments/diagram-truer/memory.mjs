// Memory of one reading and its map in workerd, the runtime of Cloudflare Workers:
// the most the process grew by, and the smallest heap the run still finishes in.
// GITHUB_TOKEN=... bun experiments/diagram-truer/memory.mjs <checkout> <owner/repo,...> [heap MB,...]
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const [code, repos, heaps = "0"] = process.argv.slice(2);
const root = resolve(code);
const dir = mkdtempSync(join(tmpdir(), "td-memory-"));
await build({
  stdin: {
    contents: `import { getGithubData } from "~/server/generate/github";
import { readRepositoryEvidence } from "~/server/generate/repository-evidence";
import { readingWorth } from "~/server/generate/repository-context";
// GitHub refuses a request without a name; Cloudflare's own network adds one.
const plain = globalThis.fetch;
globalThis.fetch = (url, init = {}) => { const headers = new Headers(init.headers); if (!headers.has("User-Agent")) headers.set("User-Agent", "gitdiagram-test"); return plain(url, { ...init, headers }); };
export default { async fetch(request) {
  const { slug, token, runs } = await request.json();
  const [username, repo] = slug.split("/");
  const one = async () => {
    const githubData = await getGithubData(username, repo, token, undefined, { keepFromArchive: readingWorth });
    const evidence = await readRepositoryEvidence({ username, repo, githubData });
    return evidence.readPaths.length;
  };
  try { return Response.json(await Promise.all(Array.from({ length: runs }, one))); } catch (error) { return new Response(String(error?.stack ?? error).slice(0, 600), { status: 500 }); }
} };`,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  mainFields: ["module", "main"],
  conditions: ["react-server", "workerd"],
  tsconfig: join(root, "tsconfig.json"),
  external: ["node:*", "crypto", "zlib", "buffer", "stream", "util"],
  outfile: join(dir, "worker.js"),
  alias: { crypto: "node:crypto" },
  logLevel: "error",
});
const status = (pid, key) =>
  Number(
    new RegExp(`${key}:\\s+(\\d+)`).exec(
      readFileSync(`/proc/${pid}/status`, "utf8"),
    )[1],
  ) / 1024;
let port = Number(process.env.PORT ?? 8950);
for (const slug of repos.split(","))
  for (const heap of heaps.split(",").map(Number)) {
    port++;
    writeFileSync(
      join(dir, "config.capnp"),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  v8Flags = [${heap ? `"--max-heap-size=${heap}"` : ""}],
  services = [ (name = "main", worker = .w), (name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true))) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ] );
const w :Workerd.Worker = ( modules = [ (name = "worker", esModule = embed "worker.js") ],
  compatibilityDate = "2026-09-01", compatibilityFlags = ["nodejs_compat"], globalOutbound = "internet" );`,
    );
    const child = spawn(
      join(
        import.meta.dirname,
        "../../node_modules/@cloudflare/workerd-linux-64/bin/workerd",
      ),
      ["serve", join(dir, "config.capnp")],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let errors = "";
    child.stderr.on("data", (d) => (errors += d));
    const ended = new Promise((r) => child.once("exit", r));
    try {
      await new Promise((r) => setTimeout(r, 700));
      const ask = (s) =>
        fetch(`http://127.0.0.1:${port}`, {
          method: "POST",
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({
            slug: s,
            token: process.env.GITHUB_TOKEN,
            runs: Number(process.env.RUNS ?? 1),
          }),
        }).then(async (r) =>
          r.ok
            ? r.json()
            : Promise.reject(Error((await r.text()).slice(0, 200))),
        );
      const started = performance.now();
      const pid = child.pid;
      const before = status(pid, "VmRSS");
      // AFTER=<repo,...>: runs before it in the same isolate, as in production.
      for (const earlier of (process.env.AFTER ?? "")
        .split(",")
        .filter(Boolean))
        await Promise.race([
          ask(earlier),
          ended.then(() => Promise.reject(Error("the runtime died"))),
        ]);
      const read = await Promise.race([
        ask(slug),
        ended.then(() => Promise.reject(Error("the runtime died"))),
      ]);
      console.log(
        slug.padEnd(24),
        `heap ${heap || "free"}`.padEnd(10),
        `read ${read} files, grew by ${(status(pid, "VmHWM") - before).toFixed(0)} MB, ${((performance.now() - started) / 1000).toFixed(1)} s`,
      );
    } catch (error) {
      console.log(
        slug.padEnd(24),
        `heap ${heap}`.padEnd(10),
        "FAILED",
        String(error).slice(0, 400),
        /heap limit|out of memory/i.exec(errors)?.[0] ?? errors.slice(0, 160),
      );
    }
    child.kill("SIGKILL");
    await ended;
  }
