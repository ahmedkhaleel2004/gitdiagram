// Saves the exact request the current code would send for every repository, so
// a change to the prompt, the evidence or the format can be run and compared.
// bun --conditions=react-server experiments/diagram-compact/prompts.ts <tag> [repo,repo]
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { zodResponseFormat, zodTextFormat } from "openai/helpers/zod";
import { architectureOutputSchema } from "~/server/generate/architecture-output";
import { toTaggedMessage } from "~/server/generate/format";
import type { GithubData, SourceBlob } from "~/server/generate/github";
import { getArchitecturePrompt } from "~/server/generate/prompts";
import {
  prepareRepositoryContext,
  readingRules,
} from "~/server/generate/repository-context";
import { fetchSourceContext } from "~/server/generate/source-context";
import { REPOS_ROOT } from "../diagram-savant/repos";
import expected from "./expected.json";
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
  return {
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
  const context = prepareRepositoryContext(githubData);
  const { isSmall } = readingRules(githubData.pathTypes);
  const sources = await fetchSourceContext({
    username,
    repo,
    githubData,
    ...context,
  });
  const user = toTaggedMessage({
    file_tree: context.fileTree,
    readme: context.readme,
    source_files: sources.text,
  });
  await Bun.write(
    join(out, `${slug.replace("/", "__")}.json`),
    JSON.stringify({
      system: getArchitecturePrompt("deepseekv4.1-flash-1214", isSmall),
      luna: getArchitecturePrompt("gpt-6-luna", isSmall),
      user,
      format: zodResponseFormat(
        architectureOutputSchema,
        "repository_architecture",
      ),
      textFormat: zodTextFormat(
        architectureOutputSchema,
        "repository_architecture",
      ),
      fileTree: githubData.fileTree,
      listedTree: context.fileTree,
      evidence: {
        readPaths: sources.readPaths ?? sources.paths,
        references: sources.references ?? {},
      },
    }),
  );
  console.log(
    slug.padEnd(48),
    "tree",
    context.fileTree.length,
    "readme",
    context.readme.length,
    "source",
    sources.text.length,
    "index",
    sources.text.indexOf("END SOURCE INDEX"),
    "excerpts",
    sources.paths.length,
  );
}
