// A repository as production reads it: its archive goes through the same
// unpacking, limits and choice of files. CODE is the checkout whose code runs,
// so the version before a change can be compared with the one after.
import { deserialize, serialize } from "bun:jsc";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { GithubData } from "~/server/generate/github";
import { REPOS_ROOT } from "../diagram-savant/repos";

export const OUT = join(import.meta.dir, "out");
export const CODE = process.env.CODE ?? join(import.meta.dir, "../..");
const from = (name: string) => import(join(CODE, "src/server/generate", name));

export const fileOf = (slug: string) => slug.replace("/", "__");

const HIDDEN =
  /(?:^|\/)(?:node_modules|vendor|venv|__pycache__|\.cache|\.tmp|\.vscode|\.idea)(?:\/|$)|\.min\.|(?:\.(?:pyc|pyo|pyd|so|dll|class|jpe?g|png|gif|ico|svg|ttf|woff2?|webp|log)|yarn\.lock|poetry\.lock)$/i;

/** Descriptions as GitHub gives them, read once. */
const aboutFile = join(OUT, "about.json");
const about: Record<string, string> = existsSync(aboutFile)
  ? await Bun.file(aboutFile).json()
  : {};

export async function loadGithubData(
  slug: string,
): Promise<{ data: GithubData; unpackMs: number }> {
  // Unpacking half a gigabyte again changes nothing while its rules do not change.
  const rules = Bun.hash(
    (
      await Promise.all(
        ["repository-archive", "repository-context"].map((name) =>
          Bun.file(join(CODE, `src/server/generate/${name}.ts`)).text(),
        ),
      )
    ).join(),
  ).toString(36);
  const saved = Bun.file(join(OUT, "unpacked", rules, fileOf(slug)));
  if (process.env.UNPACK !== "again" && (await saved.exists())) {
    const { unpackMs, data } = deserialize(await saved.arrayBuffer());
    data.archive.done = Promise.resolve(true);
    data.archive.stop = () => {};
    return { unpackMs, data };
  }
  const real = globalThis.fetch;
  const { startRepositoryArchive } = await from("repository-archive.ts");
  const { readingWorth } = await from("repository-context.ts");
  const bytes = await Bun.file(
    join(REPOS_ROOT, `${fileOf(slug)}.tar.gz`),
  ).bytes();
  globalThis.fetch = (async () => new Response(bytes)) as never;
  const [username, repo] = slug.split("/") as [string, string];
  const started = performance.now();
  const archive = startRepositoryArchive({
    username,
    repo,
    worthOf: readingWorth,
  });
  globalThis.fetch = real;
  if (!(await archive.done)) console.log(slug, "archive broke off");
  const unpackMs = performance.now() - started;
  const pathTypes = new Map<string, "blob" | "tree">();
  const sourceBlobs = new Map();
  const paths: string[] = [];
  for (const { path, type, size } of [...archive.entries].sort((a, b) =>
    a.path < b.path ? -1 : 1,
  )) {
    if (HIDDEN.test(path)) continue;
    paths.push(path);
    pathTypes.set(path, type);
    if (type === "blob") sourceBlobs.set(path, { sha: "0".repeat(40), size });
  }
  const readme = [".github/", "", "docs/"]
    .flatMap((f) =>
      ["md", "markdown", "", "rst", "txt"].map((e) =>
        paths.find((p) => p.toLowerCase() === `${f}readme${e ? "." : ""}${e}`),
      ),
    )
    .find((p) => p && archive.files.has(p));
  const result = {
    unpackMs,
    data: {
      description: about[slug],
      archive,
      defaultBranch: "HEAD",
      fileTree: paths.join("\n"),
      isPrivate: false,
      stargazerCount: null,
      pathTypes,
      sourceBlobs,
      readme: readme
        ? new TextDecoder().decode(archive.files.get(readme)!)
        : "",
    } as unknown as GithubData,
  };
  await Bun.write(
    saved,
    serialize({
      unpackMs,
      data: {
        ...result.data,
        archive: { entries: [], files: archive.files },
      },
    }),
  );
  return result;
}

/** What the model would be asked about it, and what its answer is read with. */
export async function prepare(slug: string) {
  const { data, unpackMs } = await loadGithubData(slug);
  const [username, repo] = slug.split("/") as [string, string];
  const { readRepositoryEvidence } = await from("repository-evidence.ts");
  const { getArchitecturePrompt } = await from("prompts.ts");
  const kept = data.archive!.files.size;
  const started = performance.now();
  const evidence = await readRepositoryEvidence({
    username,
    repo,
    githubData: data,
  });
  return {
    data,
    evidence,
    system: getArchitecturePrompt(evidence.isSmall) as string,
    kept,
    unpackMs,
    mapMs: performance.now() - started,
  };
}

/** A saved answer as the graph production would store. */
export async function decode(
  text: string,
  prepared: Awaited<ReturnType<typeof prepare>>,
) {
  const { architectureOutputSchema, expandArchitectureOutput } = await from(
    "architecture-output.ts",
  );
  const { isBarelyConnected } = await from("graph-connections.ts");
  const { buildFileTreeLookup, validateDiagramGraph } = await from("graph.ts");
  const graph = expandArchitectureOutput(
    architectureOutputSchema.parse(JSON.parse(text)),
    prepared.evidence.map,
  );
  const check = validateDiagramGraph(
    graph,
    buildFileTreeLookup(prepared.data.fileTree),
  );
  if (!check.valid) throw Error(check.issues[0].message);
  if (isBarelyConnected(graph)) throw Error("barely connected");
  return graph;
}

export async function slugsOf(which: string): Promise<string[]> {
  const sets: Record<string, string[]> = await Bun.file(
    join(import.meta.dir, "sets.json"),
  ).json();
  const all = [...new Set(Object.values(sets).flat())];
  return which
    .split(",")
    .flatMap((part) =>
      part === "all"
        ? all
        : (sets[part] ??
          all.filter((s) => s.toLowerCase().includes(part.toLowerCase()))),
    );
}

/** The modules a maintainer would want to see, listed before anything was drawn. */
export async function expectedModules(): Promise<Record<string, string[]>> {
  const read = (name: string) => Bun.file(join(import.meta.dir, name)).json();
  return {
    ...(await read("../diagram-compact/expected.json")),
    ...(await read("expected.json")),
  };
}
