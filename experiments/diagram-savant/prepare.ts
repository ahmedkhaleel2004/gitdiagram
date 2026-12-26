import expected from "./expected.json";
import { loadRepository } from "./repos";
import { getGithubData, matchesGitBlob } from "~/server/generate/github";
import { prepareRepositoryContext } from "~/server/generate/repository-context";
import { fetchSourceContext } from "~/server/generate/source-context";
import { join } from "node:path";
for (const slug of Object.keys(expected).reverse()) {
  const target = join(
    import.meta.dir,
    "out",
    slug.replace("/", "__") + ".json",
  );
  if (await Bun.file(target).exists()) continue;
  try {
    const [username, repo] = slug.split("/");
    const local = await loadRepository(slug);
    const githubData = await getGithubData(username, repo);
    if (githubData.isPrivate) throw Error("private");
    const context = prepareRepositoryContext(githubData);
    const sources = await fetchSourceContext({
      username,
      repo,
      githubData,
      ...context,
    });
    const mismatch = [...local.texts].filter(
      ([p, t]) =>
        !matchesGitBlob(
          Buffer.from(t),
          githubData.sourceBlobs?.get(p)?.sha ?? "",
        ),
    );
    if (mismatch.length || sources.unavailableCount)
      throw Error("Snapshot mismatch or incomplete excerpts");
    console.log(
      slug,
      sources.paths.length,
      sources.unavailableCount,
      local.texts.size,
      "mismatches",
      mismatch.length,
      mismatch.slice(0, 3).map(([p]) => p),
    );
    await Bun.write(
      target,
      JSON.stringify({
        githubData: {
          fileTree: githubData.fileTree,
          defaultBranch: githubData.defaultBranch,
          pathTypes: [...githubData.pathTypes],
        },
        context,
        sources,
      }),
    );
  } catch (e) {
    console.log(slug, String(e).slice(0, 180));
  }
}
