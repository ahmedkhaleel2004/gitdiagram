// The part of reading a repository that is our own work, files served from
// disk: bun --conditions=react-server experiments/diagram-compact/cpu.ts
import { createReferenceResolver } from "~/server/generate/source-references";
import { findUsedNames } from "~/server/generate/source-symbols";
import {
  prepareRepositoryContext,
  readingRules,
} from "~/server/generate/repository-context";
import { loadRepository } from "../diagram-savant/repos";
for (const slug of [
  "facebook/react",
  "django/django",
  "excalidraw/excalidraw",
  "redis/redis",
  "mastodon/mastodon",
  "encode/httpx",
]) {
  const { pathTypes, texts } = await loadRepository(slug);
  const sourceBlobs = new Map(
    [...texts].map(([p, t]) => [p, { sha: "", size: t.length }]),
  );
  const time = <T>(run: () => T) => {
    const t = performance.now();
    const value = run();
    return [performance.now() - t, value] as const;
  };
  const [rules] = time(() => readingRules(pathTypes));
  const [prepare] = time(() =>
    prepareRepositoryContext({
      pathTypes,
      sourceBlobs,
      fileTree: [...pathTypes.keys()].join("\n"),
      readme: "",
    } as never),
  );
  const [build, resolve] = time(() => createReferenceResolver(pathTypes));
  const big = new Map(
    [...texts].sort((a, b) => b[1].length - a[1].length).slice(0, 40),
  );
  const references: Record<string, string[]> = {};
  const [refs] = time(() => {
    for (const [p, t] of big) references[p] = resolve(p, t);
  });
  const [names] = time(() => findUsedNames(big, references));
  console.log(
    slug.padEnd(24),
    `rules ${rules.toFixed(0)} prepare ${prepare.toFixed(0)} resolver ${build.toFixed(0)} references(40 largest) ${refs.toFixed(0)} names ${names.toFixed(0)} ms`,
  );
}
