import type { DiagramGraph } from "~/features/diagram/graph";

// Up to this share of a graph's arrows may be dropped before it counts as wrong.
const MAX_DANGLING_EDGE_SHARE = 0.25;

/**
 * Drops arrows that start or end at a node the graph does not have, when they
 * are at most a quarter of its arrows. A graph with more is left as it is, and
 * fails validation.
 */
export function dropDanglingEdges(graph: DiagramGraph): {
  graph: DiagramGraph;
  droppedEdgeCount: number;
} {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const edges = graph.edges.filter(
    (edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to),
  );
  const droppedEdgeCount = graph.edges.length - edges.length;
  if (
    !droppedEdgeCount ||
    droppedEdgeCount > graph.edges.length * MAX_DANGLING_EDGE_SHARE
  )
    return { graph, droppedEdgeCount: 0 };
  return { graph: { ...graph, edges }, droppedEdgeCount };
}

/**
 * Many boxes with almost nothing joining them: valid, but not a diagram of how
 * a repository works. A small library may really have a few separate parts.
 */
export function isBarelyConnected(graph: DiagramGraph): boolean {
  return graph.nodes.length >= 6 && graph.edges.length < graph.nodes.length / 4;
}
