import type { DiagramGraph } from "~/features/diagram/graph";

const README = /^readme(?:\.[a-z0-9]+)?$/i;

/** The path that ends in `ending`; of several, the outermost if it is alone. */
function findByEnding(
  paths: Iterable<string>,
  ending: string,
): string | undefined {
  const depth = (path: string) => path.split("/").length;
  let found: string | undefined;
  let tied = false;
  for (const path of paths) {
    if (path !== ending && !path.endsWith(`/${ending}`)) continue;
    if (path === found) continue;
    if (found) {
      tied =
        depth(path) === depth(found) || (tied && depth(path) > depth(found));
      if (depth(path) >= depth(found)) continue;
    }
    found = path;
  }
  return tied ? undefined : found;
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
      findByEnding(shown, ending) ??
      findByEnding(paths, ending) ??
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
