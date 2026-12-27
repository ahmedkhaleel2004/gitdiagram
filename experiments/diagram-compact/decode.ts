// Turns a saved answer into the graph production would store.
import {
  architectureOutputSchema,
  expandArchitectureOutput,
} from "~/server/generate/architecture-output";
import { isBarelyConnected } from "~/server/generate/graph-connections";
import {
  buildFileTreeLookup,
  validateDiagramGraph,
} from "~/server/generate/graph";
import type { FileLink } from "~/server/generate/source-symbols";
import type { DiagramGraph } from "~/features/diagram/graph";

export function decode(
  text: string,
  prompt: {
    fileTree: string;
    entries: string[];
    links: Array<[string, FileLink[]]>;
  },
): { graph: DiagramGraph; dropped: number } {
  const graph = expandArchitectureOutput(
    architectureOutputSchema.parse(JSON.parse(text)),
    { entries: prompt.entries, links: new Map(prompt.links) },
  );
  const check = validateDiagramGraph(
    graph,
    buildFileTreeLookup(prompt.fileTree),
  );
  if (!check.valid) throw Error(check.issues[0]!.message);
  if (isBarelyConnected(graph)) throw Error("barely connected");
  return { graph, dropped: 0 };
}
