// Saves the exact request the current code would send for every repository, so
// a change to the prompt, the evidence or the format can be run and compared.
// bun --conditions=react-server experiments/diagram-compact/prompts.ts <tag> [repo,repo]
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import { architectureOutputSchema } from "~/server/generate/architecture-output";
import type { GithubData, SourceBlob } from "~/server/generate/github";
import { getArchitecturePrompt } from "~/server/generate/prompts";
import { readingWorth } from "~/server/generate/repository-context";
import { readRepositoryEvidence } from "~/server/generate/repository-evidence";
import { REPOS_ROOT } from "../diagram-savant/repos";
import expected from "./expected.json";
import about from "../diagram-map/about.json";
import split from "./split.json";

const [tag = "", only = ""] = process.argv.slice(2);
if (!tag) throw Error("Name the prompts");
// The paths production leaves out of a tree (github.ts, not exported there).
const HIDDEN =
  /(?:^|\/)(?:node_modules|vendor|venv|__pycache__|\.cache|\.tmp|\.vscode|\.idea)(?:\/|$)|\.min\.|(?:\.(?:pyc|pyo|pyd|so|dll|class|jpe?g|png|gif|ico|svg|ttf|woff2?|webp|log)|yarn\.lock|poetry\.lock)$/i;

async function loadGithubData(slug: string): Promise<GithubData> {
  const dir = join(REPOS_ROOT, slug.replace("/", "__"));
  const listed = Bun.spawnSync(
    ["find", dir, "-mindepth", "1", "-printf", "%y\t%s\t%P\n"],
    { maxBuffer: 1 << 30 },
  )
    .stdout.toString()
    .trim()
    .split("\n");
  const paths: string[] = [];
  const pathTypes = new Map<string, "blob" | "tree">();
  const sourceBlobs = new Map<string, SourceBlob>();
  const files = new Map<string, Uint8Array>();
  for (const line of listed
    .map((l) => l.split("\t"))
    .sort((a, b) => (a[2]! < b[2]! ? -1 : 1))) {
    const [type, , path] = line as [string, string, string];
    if (HIDDEN.test(path)) continue;
    paths.push(path);
    if (type === "d") pathTypes.set(path, "tree");
    // axum keeps its README behind a link; GitHub shows what it points at.
    if (type !== "f" && !/^README\.md$/.test(path)) continue;
    pathTypes.set(path, "blob");
    const bytes = await readFile(join(dir, path));
    if (readingWorth(path, bytes.length) > 0) files.set(path, bytes);
    sourceBlobs.set(path, {
      sha: createHash("sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex"),
      size: bytes.length,
    });
  }
  const readme = [".github/", "", "docs/"]
    .flatMap((f) =>
      [
        "README.md",
        "readme.md",
        "Readme.md",
        "README.markdown",
        "README",
        "README.rst",
      ].map((n) => f + n),
    )
    .find((p) => pathTypes.has(p));
  const info = (about as Record<string, { description?: string | null }>)[slug];
  return {
    description: info?.description ?? undefined,
    // As it arrives in production: ONE_BY_ONE=1 is without it.
    archive: process.env.ONE_BY_ONE
      ? undefined
      : { done: Promise.resolve(true), entries: [], files, stop: () => {} },
    defaultBranch: "HEAD",
    fileTree: paths.join("\n"),
    isPrivate: false,
    stargazerCount: null,
    pathTypes,
    sourceBlobs,
    readme: readme ? await readFile(join(dir, readme), "utf8") : "",
  };
}

// Production reads files from GitHub's file host; here they come from the copy on disk.
globalThis.fetch = (async (input: string) => {
  const [, owner, repo, , ...path] = new URL(String(input)).pathname
    .split("/")
    .map(decodeURIComponent);
  const file = join(REPOS_ROOT, `${owner}__${repo}`, ...path);
  return existsSync(file) && (await stat(file)).isFile()
    ? new Response(await readFile(file))
    : new Response("", { status: 404 });
}) as unknown as typeof fetch;

const out = join(import.meta.dir, "out/prompts", tag);
await mkdir(out, { recursive: true });
for (const slug of Object.keys(expected)) {
  if (
    only === "small"
      ? !split.small.includes(slug)
      : only && !only.split(",").some((part) => slug.includes(part))
  )
    continue;
  const [username, repo] = slug.split("/") as [string, string];
  const githubData = await loadGithubData(slug);
  const started = performance.now();
  const evidence = await readRepositoryEvidence({ username, repo, githubData });
  const ms = performance.now() - started;
  await Bun.write(
    join(out, `${slug.replace("/", "__")}.json`),
    JSON.stringify({
      system: getArchitecturePrompt(evidence.isSmall),
      user: evidence.prompt,
      format: zodResponseFormat(
        architectureOutputSchema,
        "repository_architecture",
      ),
      textFormat: zodTextFormat(
        architectureOutputSchema,
        "repository_architecture",
      ),
      fileTree: githubData.fileTree,
      entries: evidence.map.entries,
      links: [...evidence.map.links],
    }),
  );
  console.log(
    slug.padEnd(48),
    "read",
    evidence.readPaths.length,
    "missed",
    evidence.unavailableCount,
    "map",
    evidence.map.text.length,
    "prompt",
    evidence.prompt.length,
    `${ms.toFixed(0)} ms`,
  );
}
