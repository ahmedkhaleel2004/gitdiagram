// Turns a saved answer into the graph production would store, the way the live
// route does it. Answers in the format before this change are still readable.
import {
  architectureOutputSchema,
  expandArchitectureOutput,
} from "~/server/generate/architecture-output";
import {
  applyEdgeEvidence,
  type EdgeEvidenceContext,
} from "~/server/generate/edge-evidence";
import {
  buildFileTreeLookup,
  isRepairableWithoutRetry,
  normalizeKnownGraphPaths,
  stripUnknownGraphPaths,
  validateDiagramGraph,
} from "~/server/generate/graph";
import { completeGraphPaths } from "~/server/generate/graph-paths";
import { dropDanglingEdges } from "~/server/generate/graph-connections";
import {
  diagramGraphSchema,
  type DiagramGraph,
} from "~/features/diagram/graph";

function expandLongForm(answer: any): DiagramGraph {
  return diagramGraphSchema.parse({
    groups: answer.graph.groups.map((group: object) => ({
      ...group,
      description: null,
    })),
    nodes: answer.graph.nodes.map((node: object) => ({
      ...node,
      type: "component",
      description: null,
    })),
    edges: answer.graph.edges.map((edge: object) => ({
      ...edge,
      description: null,
    })),
  });
}

export function decode(
  text: string,
  prompt: { fileTree: string; evidence: EdgeEvidenceContext },
): { graph: DiagramGraph; dropped: number } {
  const answer = JSON.parse(text);
  const expanded =
    answer.graph?.nodes?.[0]?.id !== undefined
      ? expandLongForm(answer)
      : expandArchitectureOutput(architectureOutputSchema.parse(answer));
  const tree = buildFileTreeLookup(prompt.fileTree);
  const { graph, droppedEdgeCount } = dropDanglingEdges(
    normalizeKnownGraphPaths(
      completeGraphPaths(expanded, tree, [
        ...prompt.evidence.readPaths,
        ...Object.values(prompt.evidence.references).flat(),
      ]),
      tree,
    ),
  );
  const check = validateDiagramGraph(graph, tree);
  if (!check.valid && !isRepairableWithoutRetry(check.issues))
    throw Error(`needs a repair: ${check.issues[0]!.message}`);
  return {
    graph: applyEdgeEvidence(
      stripUnknownGraphPaths(graph, tree).graph,
      prompt.evidence,
      tree,
    ).graph,
    dropped: droppedEdgeCount,
  };
}
