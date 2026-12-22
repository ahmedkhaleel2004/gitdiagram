import { z } from "zod";
import {
  diagramGraphSchema,
  MAX_GRAPH_GROUPS,
  MAX_GRAPH_NODES,
  type DiagramGraph,
} from "~/features/diagram/graph";
import { chooseEdges, type WrittenEdge } from "./edge-choice";
import { leadOf } from "./folder-lead";
import type { RepositoryMap } from "./repository-map";

// The answer costs more than half of the wait, so it is written in the numbers
// of the repository map (repository-map.ts):
//   "7 | Checkout handler"        file or folder 7 of the map
//   "7b | Coupon rules"           a second part inside the same file
//   "7+8+9 | Payment adapters"    several places that do one job
//   "x1 | Stripe | hexagon"       something outside the repository
//   "7 > 9 prices cart; ~x1 charges card"   arrows, under their caller; "~" dashed
// Listing a caller's arrows together makes the model look at what the map says
// that file uses: arrows the code backs went from 80% to 92%.
// No length limits in these patterns: with "{1,72}" for a label Sarvam writes
// 120 tokens a second instead of 300. sarvam.ts caps the whole answer.
const ID = "(?:[0-9]+[a-z]?|x[0-9]+)";
// Not a quote either: llama.cpp writes a pattern into its grammar as it is, and
// a bare quote there would break the JSON around it.
const TEXT = '[^|"\\\\\\n]+';
const VERB = '[^|;>"\\\\\\n]+';
const NODE_LINE = new RegExp(
  `^(?:[0-9]+(?:[a-z]|(?:\\+[0-9]+)+)?|x[0-9]+) \\| ${TEXT}( \\| (database|queue|document|circle|hexagon))?$`,
);
const EDGE_LINE = new RegExp(`^${ID} > ~?${ID} ${VERB}(; ~?${ID} ${VERB})*$`);
// GPT-6 Luna copies the map's lines into its answer, 45 arrows where 28 fit,
// whatever the prompt says. The format it is held to has room for about 30.
const MAX_CALLERS = 16;
const SHORT_EDGE_LINE = new RegExp(
  `^${ID} > ~?${ID} ${VERB}(; ~?${ID} ${VERB})?(; ~?${ID} ${VERB})?$`,
);

// Keep the human-readable overview first so it can stream before the graph.
export const architectureOutputSchema = z.object({
  explanation: z.string().trim().min(1),
  groups: z
    .array(
      z.object({
        name: z.string(),
        nodes: z.array(z.string().regex(NODE_LINE)),
      }),
    )
    .min(1),
  edges: z.array(z.string().regex(EDGE_LINE)),
});

const shortOutputSchema = architectureOutputSchema.extend({
  edges: z.array(z.string().regex(SHORT_EDGE_LINE)).max(MAX_CALLERS),
});

/** What a model is asked for. An answer with a little more is still read. */
export function architectureRequestSchema(isSmall: boolean) {
  return isSmall ? architectureOutputSchema : shortOutputSchema;
}

// The stored graph's own limit.
const MAX_LABEL = 72;

type ArchitectureOutput = z.infer<typeof architectureOutputSchema>;

/** An id as a person would write it in Mermaid: "Checkout handler" is checkout_handler. */
function uniqueId(name: string, taken: Set<string>, fallback: string): string {
  const words = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const base = words.replace(/^[^a-z]+|_+$/g, "").slice(0, 40) || fallback;
  let id = base;
  for (let count = 2; taken.has(id); count++) id = `${base}_${count}`;
  taken.add(id);
  return id;
}

function readEdges(lines: readonly string[]): WrittenEdge[] {
  return lines.flatMap((line) => {
    const cut = line.indexOf(" > ");
    const from = line.slice(0, cut).trim();
    return (
      line
        .slice(cut + 3)
        // Now and then a comma stands where a semicolon should.
        .split(/;|,(?=\s*~?(?:\d+[a-z]?|x\d+)\s)/)
        .flatMap((part) => {
          const [, dash, to, label] =
            /^\s*(~?)\s*(\S+)\s+(.*\S)\s*$/.exec(part) ?? [];
          return to && label
            ? [{ from, to, label, dashed: Boolean(dash) }]
            : [];
        })
    );
  });
}

/**
 * The answer as the graph that is stored, compiled and read everywhere else.
 * `entries` are the places the map numbers. `chooseEdges` picks what to draw. Too
 * many nodes keep the best-connected ones. Throws when it breaks the stored
 * graph's own rules (an empty label), like an answer that breaks the schema.
 */
export function expandArchitectureOutput(
  output: Pick<ArchitectureOutput, "groups" | "edges">,
  map: Pick<
    RepositoryMap,
    "entries" | "links" | "projects" | "commons" | "isSmall" | "leads"
  >,
): DiagramGraph {
  const written = readEdges(output.edges);
  const arrows = new Map<string, number>();
  for (const { from, to } of written)
    for (const id of [from, to]) arrows.set(id, (arrows.get(id) ?? 0) + 1);

  const seen = new Set<string>();
  // An arrow may name any of the places a node stands for.
  const aliases = new Map<string, string>();
  const drawn = output.groups.flatMap(({ name, nodes }) =>
    nodes.flatMap((line) => {
      const [numbers = "", label = "", shape] = line.split(" | ");
      const [id = "", ...others] = numbers.split("+");
      if (seen.has(id)) return [];
      for (const number of [id, ...others]) seen.add(number);
      // A number the map does not have is a part with no place of its own,
      // unless there is only one place it can be.
      const path = id.startsWith("x")
        ? null
        : (map.entries[parseInt(id) - 1] ??
          (map.entries.length === 1 ? map.entries[0]! : null));
      const paths = [
        path,
        ...others.map((number) => map.entries[Number(number) - 1]),
      ].flatMap((place) => place ?? []);
      for (const number of others) aliases.set(number, id);
      return [
        { id, label, path, paths, shape: shape ?? "box", group: name.trim() },
      ];
    }),
  );
  const picked =
    drawn.length <= MAX_GRAPH_NODES
      ? drawn
      : drawn
          .map((node, order) => ({ node, order }))
          .sort(
            (a, b) =>
              (arrows.get(b.node.id) ?? 0) - (arrows.get(a.node.id) ?? 0) ||
              a.order - b.order,
          )
          .slice(0, MAX_GRAPH_NODES)
          .sort((a, b) => a.order - b.order)
          .map(({ node }) => node);
  /** The node of an arrow's end, also when it names a place inside that node. */
  const endOf = (id: string): string => {
    if (picked.some((node) => node.id === id)) return id;
    const alias = aliases.get(id);
    if (alias) return alias;
    const path = id.startsWith("x") ? undefined : map.entries[parseInt(id) - 1];
    const around = picked
      .flatMap(({ id: node, paths }) => paths.map((place) => ({ node, place })))
      .filter(({ place }) => path?.startsWith(`${place}/`))
      .sort((a, b) => b.place.length - a.place.length)[0];
    return around?.node ?? id;
  };
  const edges = chooseEdges({
    nodes: picked,
    edges: written.map((edge) => ({
      ...edge,
      from: endOf(edge.from),
      to: endOf(edge.to),
    })),
    links: map.links,
    projects: map.projects,
    commons: map.commons,
    isSmall: map.isSmall,
  });
  // A box nothing joins says nothing about how the repository works. Where most
  // are loose the answer itself has failed (graph-connections.ts), so they stay.
  const joined = new Set(edges.flatMap(({ from, to }) => [from, to]));
  const nodes =
    !map.isSmall && joined.size >= Math.max(5, picked.length / 2)
      ? picked.filter(({ id }) => joined.has(id))
      : picked;

  // Arrows were checked by all of a folder; what its box opens is the file that
  // stands for it, where one does.
  const opened = new Set(nodes.map(({ path }) => path));
  const opens = (path: string | null, label: string): string | null => {
    const file = path && leadOf(path, map.leads.get(path) ?? [], label);
    if (!file || opened.has(file)) return path;
    opened.add(file);
    return file;
  };

  const taken = new Set<string>();
  const groups = new Map<string, string>();
  for (const { group } of nodes)
    if (group && !groups.has(group) && groups.size < MAX_GRAPH_GROUPS)
      groups.set(group, uniqueId(group, taken, "group"));
  // Mermaid gives groups and nodes one set of ids.
  const ids = new Map(
    nodes.map(({ id, label }) => [id, uniqueId(label, taken, "part")]),
  );
  return diagramGraphSchema.parse({
    groups: Array.from(groups, ([label, id]) => ({
      id,
      label: label.slice(0, MAX_LABEL),
      description: null,
    })),
    nodes: nodes.map(({ id, label, path, shape, group }) => ({
      id: ids.get(id),
      label: label.slice(0, MAX_LABEL),
      type: "component",
      description: null,
      groupId: groups.get(group) ?? null,
      path: opens(path, label),
      shape,
    })),
    edges: edges.map(({ from, to, label, dashed, evidencePath }) => ({
      from: ids.get(from),
      to: ids.get(to),
      label: label.slice(0, MAX_LABEL),
      description: null,
      style: dashed ? "dashed" : "solid",
      evidencePath,
    })),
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
