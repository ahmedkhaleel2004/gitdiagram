import type {
  DiagramGraph,
  DiagramGraphEdge,
  DiagramGraphNode,
} from "~/features/diagram/graph";

/** What the model was actually shown, for checking the files it cites. */
export interface EdgeEvidenceContext {
  /** Every repository file read in full (excerpted or reference-only). */
  readPaths: readonly string[];
  /** For each file read, the repository files it imports or names. */
  references: Readonly<Record<string, readonly string[]>>;
}

const README = /^readme(?:\.[a-z0-9]+)?$/i;

function covers(nodePath: string, path: string): boolean {
  return path === nodePath || path.startsWith(`${nodePath}/`);
}

// Languages where a file that uses another one says so: it imports it, or names
// its type. A C header, a Ruby constant or a Go neighbour in the same package
// can be used without that, so silence there proves nothing.
const JVM = /\.(?:java|kts?|scala)$/i;
const FAMILIES = [
  /\.(?:[cm]?[jt]sx?|vue|svelte)$/i,
  /\.py$/i,
  /\.rs$/i,
  /\.go$/i,
  JVM,
  /\.cs$/i,
  /\.swift$/i,
  /\.php$/i,
];
const BARREL = /(?:^|\/)(?:(?:index|mod)\.[^/]+|lib\.rs|__init__\.py)$/i;

function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function topFolder(path: string): string {
  return path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
}

/** A reference to `target`, or to the module file that re-exports it. */
function reaches(reference: string, target: string): boolean {
  return (
    covers(target, reference) ||
    covers(reference, target) ||
    (BARREL.test(reference) && covers(folderOf(reference), target))
  );
}

/**
 * Whether GitDiagram read the caller's whole file and it never mentions the
 * other one, nor the other way round. A reviewer found a quarter of such
 * arrows contradicted, against one in fifty that a reference backs. Parts that
 * never import each other at all (a web client and its API) talk some other
 * way, and are left alone.
 */
function isContradicted(
  from: DiagramGraphNode | undefined,
  to: DiagramGraphNode | undefined,
  context: EdgeEvidenceContext,
): boolean {
  if (!from?.path || !to?.path || from.path === to.path) return false;
  const [a, b] = [from.path, to.path];
  const family = FAMILIES.find((pattern) => pattern.test(a));
  if (!family?.test(b)) return false;
  if (/\.go$/i.test(a) && folderOf(a) === folderOf(b)) return false;
  // Silence counts only where the language's references resolve at all.
  const resolves = Object.entries(context.references).some(
    ([file, paths]) => family.test(file) && paths.length > 0,
  );
  if (!context.references[a] || !resolves) return false;
  // Spring starts and joins its parts without either naming the other.
  if (JVM.test(a) && !context.references[a].length) return false;
  const mentions = (file: string, target: string) =>
    (context.references[file] ?? []).some((path) => reaches(path, target));
  if (mentions(a, b) || mentions(b, a)) return false;
  const [mine, theirs] = [topFolder(a), topFolder(b)];
  return (
    mine === theirs ||
    Object.entries(context.references).some(
      ([file, paths]) =>
        topFolder(file) === mine &&
        paths.some((path) => topFolder(path) === theirs),
    )
  );
}

/**
 * A citation must be a file the model was shown: one GitDiagram read, or the
 * README it was given. A file known only by its name in the tree cannot show
 * a relationship, so citing it is dropped. So is a file that belongs to
 * neither side and does not reference both (the wiring file that constructs
 * both sides is kept). An edge left uncited is given the file that imports or
 * names the other side, when one of the files read does; this is the same
 * reference list the model saw in the source index.
 *
 * An arrow the code read contradicts is dropped, or drawn dashed with no
 * citation when it is all that joins one of its two nodes to the diagram.
 */
export function applyEdgeEvidence(
  graph: DiagramGraph,
  context: EdgeEvidenceContext,
  fileTreeLookup: ReadonlySet<string>,
): {
  graph: DiagramGraph;
  strippedEvidenceCount: number;
  filledEvidenceCount: number;
  contradictedEdgeCount: number;
} {
  const seen = new Set(context.readPaths);
  const readmes = new Set<string>();
  for (const path of fileTreeLookup) if (README.test(path)) readmes.add(path);
  const relevant = (
    file: string,
    from?: DiagramGraphNode,
    to?: DiagramGraphNode,
  ) => {
    if (readmes.has(file)) return true;
    if (!seen.has(file)) return false;
    if ([from?.path, to?.path].some((path) => path && covers(path, file)))
      return true;
    const references = context.references[file] ?? [];
    return [from?.path, to?.path].every(
      (path) => path && references.some((reference) => covers(path, reference)),
    );
  };
  const nodes = new Map<string, DiagramGraphNode>(
    graph.nodes.map((node) => [node.id, node]),
  );
  const support = (from?: DiagramGraphNode, to?: DiagramGraphNode) => {
    if (!from?.path || !to?.path) return null;
    for (const [a, b] of [
      [from.path, to.path],
      [to.path, from.path],
    ] as const) {
      for (const file of context.readPaths) {
        if (!covers(a, file)) continue;
        // Two responsibilities of one file that was read.
        if (a === b) {
          if (file === a) return file;
          continue;
        }
        if (context.references[file]?.some((path) => covers(b, path)))
          return file;
      }
    }
    return null;
  };
  let strippedEvidenceCount = 0;
  let filledEvidenceCount = 0;
  const contradicted = new Set<DiagramGraphEdge>();
  const cited = graph.edges.map((edge) => {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    let evidencePath = edge.evidencePath ?? null;
    if (evidencePath && !relevant(evidencePath, from, to)) {
      strippedEvidenceCount += 1;
      evidencePath = null;
    }
    // The ends' own files don't show it; the README or a wiring file may.
    const own = [from?.path, to?.path].some(
      (path) => path && evidencePath && covers(path, evidencePath),
    );
    const shownElsewhere = evidencePath && !own;
    if (!shownElsewhere && isContradicted(from, to, context)) {
      const unproven = {
        ...edge,
        style: "dashed" as const,
        evidencePath: null,
      };
      contradicted.add(unproven);
      return unproven;
    }
    if (!evidencePath) {
      evidencePath = support(from, to);
      if (evidencePath) filledEvidenceCount += 1;
    }
    return evidencePath === (edge.evidencePath ?? null)
      ? edge
      : { ...edge, evidencePath };
  });
  const arrows = new Map<string, number>();
  for (const edge of cited)
    for (const id of new Set([edge.from, edge.to]))
      arrows.set(id, (arrows.get(id) ?? 0) + 1);
  const edges = cited.filter((edge) => {
    if (!contradicted.has(edge)) return true;
    if (arrows.get(edge.from) === 1 || arrows.get(edge.to) === 1) return true;
    for (const id of new Set([edge.from, edge.to]))
      arrows.set(id, arrows.get(id)! - 1);
    return false;
  });
  return {
    graph:
      strippedEvidenceCount || filledEvidenceCount || contradicted.size
        ? { ...graph, edges }
        : graph,
    strippedEvidenceCount,
    filledEvidenceCount,
    contradictedEdgeCount: contradicted.size,
  };
}
