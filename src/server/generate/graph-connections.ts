import type { DiagramGraph } from "~/features/diagram/graph";

/**
 * Many boxes with almost nothing joining them: valid, but not a diagram of how
 * a repository works. Nor are three boxes that nothing joins.
 */
export function isBarelyConnected(graph: DiagramGraph): boolean {
  const { length: nodes } = graph.nodes;
  const { length: edges } = graph.edges;
  return nodes >= 6 ? edges < nodes / 4 : nodes >= 3 && !edges;
}
