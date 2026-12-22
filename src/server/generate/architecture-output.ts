import { z } from "zod";
import {
  diagramGraphSchema,
  MAX_GRAPH_EDGES,
  MAX_GRAPH_GROUPS,
  MAX_GRAPH_NODES,
  type DiagramGraph,
} from "~/features/diagram/graph";

// The answer costs more than half of the wait, and most of a plain JSON graph is
// repeated keys, group names and paths. So each node and each arrow is one line:
//   "client | Sync and async client | httpx/_client.py"
//   "user | Python caller | - | circle"
//   "client > auth | runs auth flow"         "~" instead of ">" draws it dashed
//   "cli > client | sends request | README.md"   only when neither end shows it
// Nodes are listed under their group, so a node cannot name a missing one.
// No length limits in these patterns: with "{1,72}" for a label Sarvam writes
// 120 tokens a second instead of 300. sarvam.ts caps the whole answer.
const ID = "[a-z][a-z0-9_]*";
// Not a quote either: llama.cpp writes a pattern into its grammar as it is, and
// a bare quote there would break the JSON around it.
const TEXT = '[^|"\\\\\\n]+';
const NODE_LINE = new RegExp(
  `^${ID} \\| ${TEXT} \\| ${TEXT}( \\| (database|queue|document|circle|hexagon))?$`,
);
const EDGE_LINE = new RegExp(`^${ID} [>~] ${ID} \\| ${TEXT}( \\| ${TEXT})?$`);
const NO_PATH = "-";

// Keep the human-readable overview first so it can stream before the graph.
export const architectureOutputSchema = z.object({
  explanation: z.string().trim().min(1),
  groups: z
    .array(
      z.object({
        name: z.string(),
        nodes: z.array(z.string().regex(NODE_LINE)).max(MAX_GRAPH_NODES),
      }),
    )
    .min(1)
    .max(MAX_GRAPH_GROUPS + 1),
  edges: z.array(z.string().regex(EDGE_LINE)).max(MAX_GRAPH_EDGES),
});

type ArchitectureOutput = z.infer<typeof architectureOutputSchema>;

function groupId(name: string, taken: ReadonlySet<string>): string {
  const words = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const base = words.replace(/^[^a-z]+|_+$/g, "") || "group";
  let id = base;
  for (let count = 2; taken.has(id); count++) id = `${base}_${count}`;
  return id;
}

function keepBestConnected<Node extends { id?: string }>(
  nodes: Node[],
  edges: ReadonlyArray<{ from: string; to: string }>,
): Node[] {
  if (nodes.length <= MAX_GRAPH_NODES) return nodes;
  const arrows = (node: Node) =>
    edges.filter((edge) => edge.from === node.id || edge.to === node.id).length;
  const best = new Set(
    [...nodes].sort((a, b) => arrows(b) - arrows(a)).slice(0, MAX_GRAPH_NODES),
  );
  return nodes.filter((node) => best.has(node));
}

/**
 * The answer as the graph that is stored, compiled and read everywhere else.
 * A schema can't count nodes across groups, so an answer with a few too many
 * keeps its best-connected ones. Throws when it breaks the stored graph's own
 * rules (an empty label), like an answer that breaks the schema.
 */
export function expandArchitectureOutput(
  output: Pick<ArchitectureOutput, "groups" | "edges">,
): DiagramGraph {
  const groups = new Map<string, { id: string; label: string }>();
  const drawn = output.groups.flatMap(({ name, nodes: lines }) => {
    const label = name.trim();
    let group = groups.get(label);
    if (label && lines.length && !group) {
      const taken = new Set([...groups.values()].map((entry) => entry.id));
      group = { id: groupId(label, taken), label };
      groups.set(label, group);
    }
    return lines.map((line) => {
      const [id, nodeLabel, path, shape] = line.split(" | ");
      return {
        id,
        label: nodeLabel,
        type: "component",
        description: null,
        groupId: group?.id ?? null,
        path: path === NO_PATH ? null : path,
        shape: shape ?? "box",
      };
    });
  });
  // A part listed again under a second group is the same part. Two parts that
  // were given one id ("backends" of the database and of the templates) each
  // get their own, and an arrow means the one beside its other end.
  const once: typeof drawn = [];
  const sharing = new Map<string, typeof drawn>();
  for (const node of drawn) {
    const others = sharing.get(node.id!) ?? [];
    if (others.some((other) => other.path === node.path)) continue;
    const own = others.length
      ? { ...node, id: `${node.id}_${others.length + 1}` }
      : node;
    sharing.set(node.id!, [...others, own]);
    once.push(own);
  }
  const resolve = (id: string, otherEnd: string) => {
    const [first, ...more] = sharing.get(id) ?? [];
    if (!more.length) return id;
    const beside = sharing.get(otherEnd)?.[0]?.groupId;
    return [first!, ...more].find((node) => node.groupId === beside)?.id ?? id;
  };
  const paths = new Map(once.map((node) => [node.id, node.path]));
  const arrows = output.edges.map((line) => {
    const [ends = "", label, evidencePath] = line.split(" | ");
    const [start = "", arrow, end = ""] = ends.split(" ");
    const from = resolve(start, end);
    const to = resolve(end, start);
    const dashed = arrow === "~";
    return {
      from,
      to,
      label,
      description: null,
      style: dashed ? "dashed" : "solid",
      // A solid arrow with no file is one its own end shows, the caller first.
      evidencePath:
        evidencePath ??
        (dashed ? null : (paths.get(from) ?? paths.get(to) ?? null)),
    };
  });
  const kept = keepBestConnected(once, arrows);
  const left = new Set(once.filter((n) => !kept.includes(n)).map((n) => n.id));
  return diagramGraphSchema.parse({
    groups: [...groups.values()]
      .filter((group) => kept.some((node) => node.groupId === group.id))
      .map((group) => ({ ...group, description: null })),
    nodes: kept,
    edges: arrows.filter(({ from, to }) => !left.has(from) && !left.has(to)),
  });
}

/** Decode only the leading explanation string; never expose partial graph JSON.
 * An incomplete escape stays buffered until the next chunk. Final acceptance
 * still requires the complete response to pass architectureOutputSchema. */
export function readArchitectureProgress(raw: string): {
  text: string;
  complete: boolean;
} {
  const prefix = /^\s*\{\s*"explanation"\s*:\s*"/.exec(raw);
  if (!prefix) return { text: "", complete: false };
  const start = prefix[0].length - 1;
  let end = start + 1;
  let complete = false;
  while (end < raw.length) {
    const character = raw[end];
    if (character === '"') {
      complete = true;
      break;
    }
    if (character === "\\") {
      const length = raw[end + 1] === "u" ? 6 : 2;
      if (end + length > raw.length) break;
      end += length;
    } else end++;
  }
  try {
    return {
      text: JSON.parse(`${raw.slice(start, end)}"`) as string,
      complete,
    };
  } catch {
    return { text: "", complete: false };
  }
}
