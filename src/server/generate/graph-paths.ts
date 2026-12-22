import type { DiagramGraph } from "~/features/diagram/graph";

const README = /^readme(?:\.[a-z0-9]+)?$/i;

const depth = (path: string) => path.split("/").length;

/**
 * The path that ends in `ending`. Of several it is the outermost, and of
 * several of those the one the files read name clearly most often (`uses`).
 */
function findByEnding(
  paths: Iterable<string>,
  ending: string,
  uses: ReadonlyMap<string, number>,
): string | undefined {
  const fitting = [...paths].filter(
    (path) => path === ending || path.endsWith(`/${ending}`),
  );
  const outermost = Math.min(...fitting.map(depth));
  const [first, second] = fitting
    .filter((path) => depth(path) === outermost)
    .map((path) => ({ path, uses: uses.get(path) ?? 0 }))
    .sort((a, b) => b.uses - a.uses);
  return !second || first!.uses >= 2 * second.uses + 1
    ? first?.path
    : undefined;
}

/**
 * Writes out the paths of a compact answer. The model names a file by the
 * shortest ending that is its alone ("_client.py"): it is looked for first in
 * the files it was shown (`listed`), then in the whole tree. An inner file of
 * the same name is named with its folder, so a bare name means the outermost
 * one. A folder it got wrong is corrected when only one file it was shown has
 * that name under the same top folder. Anything else is left as it is and
 * loses its link, like any unknown path. "README.md" stands for the README
 * whatever it is really called.
 */
export function completeGraphPaths(
  graph: DiagramGraph,
  paths: ReadonlySet<string>,
  listed: readonly string[],
): DiagramGraph {
  // `listed` repeats a file for every other file that names it.
  const uses = new Map<string, number>();
  for (const path of listed) uses.set(path, (uses.get(path) ?? 0) + 1);
  const shown = new Set(listed);
  const readme = paths.has("README.md")
    ? "README.md"
    : [...paths].find((path) => README.test(path));
  const completed = new Map<string, string>();
  const complete = (written: string): string => {
    const ending = written.trim().replace(/^\.\//, "").replace(/\/+$/, "");
    if (!ending || paths.has(ending)) return written;
    const known = completed.get(ending);
    if (known) return known;
    const [top = "", ...inner] = ending.split("/");
    const name = inner.at(-1);
    const misplaced = name
      ? [...shown].filter((path) => path.endsWith(`/${name}`))
      : [];
    const path =
      findByEnding(shown, ending, uses) ??
      findByEnding(paths, ending, uses) ??
      (misplaced.length === 1 && misplaced[0]!.startsWith(`${top}/`)
        ? misplaced[0]!
        : written);
    completed.set(ending, path);
    return path;
  };
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.path ? { ...node, path: complete(node.path) } : node,
    ),
    edges: graph.edges.map((edge) =>
      edge.evidencePath
        ? {
            ...edge,
            evidencePath: README.test(edge.evidencePath)
              ? (readme ?? edge.evidencePath)
              : complete(edge.evidencePath),
          }
        : edge,
    ),
  };
}
