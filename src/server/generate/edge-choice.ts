import { WEAK_LINK, type FileLink } from "./source-symbols";

/** An arrow as the model wrote it, between places on the repository map. */
export interface WrittenEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
}

export interface GroundedEdge extends WrittenEdge {
  /** The file that shows it. */
  evidencePath: string | null;
}

export interface MapNode {
  id: string;
  /** A file or folder of the repository, or null for something outside it. */
  path: string | null;
}

export type FileLinks = ReadonlyMap<string, readonly FileLink[]>;

// A reader follows about this many arrows; the best supported ones are kept.
const MAX_EDGES = 28;
const MAX_EDGES_WITH_LOOSE_ENDS = 36;

// Languages where a file that uses another one says so. A Ruby constant, a C
// header or a page's global script can be used without that.
const FAMILIES = [
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i,
  /\.py$/i,
  /\.rs$/i,
  /\.go$/i,
  /\.(?:java|kts?|scala)$/i,
  /\.cs$/i,
  /\.swift$/i,
  /\.php$/i,
  /\.dart$/i,
];

function covers(place: string, path: string): boolean {
  return path === place || path.startsWith(`${place}/`);
}

function familiesIn(files: readonly string[]): Set<RegExp> {
  return new Set(
    FAMILIES.filter((family) => files.some((file) => family.test(file))),
  );
}

const VERB =
  /^(?:add|append|apply|attach|authenticate|authorize|bind|build|calculate|call|check|clear|close|collect|compile|compute|configure|connect|convert|copy|create|decode|decrypt|delete|detect|dispatch|download|draw|emit|encode|encrypt|enqueue|execute|export|extract|fetch|filter|find|format|generate|get|handle|import|index|initialize|insert|install|launch|list|load|log|make|merge|normalize|notify|open|parse|persist|play|poll|prepare|process|publish|push|query|read|receive|record|refresh|register|remove|render|request|resolve|restore|retry|run|save|scan|schedule|search|select|send|serialize|serve|set|show|sign|sort|split|spawn|start|stop|store|stream|submit|subscribe|sync|transform|translate|update|upload|validate|verify|wait|watch|write)$/;

/**
 * A link in the words of an arrow: loadConfig "loads config", new Client()
 * "creates client". Null for a name that says neither.
 */
function toVerb(link: FileLink & { file: string }): string | null {
  if (!link.name || link.weight < WEAK_LINK) return null;
  const words = link.name
    .replace(/_+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .split(" ");
  if (words.length > 4) return null;
  const [verb = "", ...rest] = words;
  if (rest.length && verb === "new") return ["creates", ...rest].join(" ");
  if (rest.length && VERB.test(verb)) {
    const ending = /(?:s|x|ch|sh)$/.test(verb)
      ? `${verb}es`
      : /[^aeiou]y$/.test(verb)
        ? `${verb.slice(0, -1)}ies`
        : `${verb}s`;
    return [ending, ...rest].join(" ");
  }
  // Go and C# also give functions a capital.
  return link.isCalled &&
    /^[A-Z][a-z]/.test(link.name) &&
    !/\.(?:go|cs)$/i.test(link.file)
    ? ["creates", ...words].join(" ")
    : null;
}

/**
 * Of the arrows a model wrote, the ones to draw. The code was read whole, so
 * it says which are true: of the arrows where the caller's file uses the other
 * one, a reviewer found 1 in 100 wrong; where only the other uses the caller,
 * or neither does, 12 to 22 (experiments/diagram-map). Those are drawn, dashed,
 * only where nothing else joins a node to the diagram. Parts the
 * model left apart are joined by a call the code shows, if its name can be read as a verb.
 */
export function chooseEdges(params: {
  nodes: readonly MapNode[];
  edges: readonly WrittenEdge[];
  links: FileLinks;
}): GroundedEdge[] {
  const { nodes, links } = params;
  const places = new Map(nodes.map((node) => [node.id, node.path]));
  const filesOf = new Map<string, string[]>();
  for (const path of new Set(places.values()))
    if (path)
      filesOf.set(
        path,
        [...links.keys()].filter((file) => covers(path, file)),
      );
  /** The best link from a file of one place to a file of the other. */
  const linkBetween = (a: string, b: string) => {
    let best: (FileLink & { file: string }) | null = null;
    for (const file of filesOf.get(a) ?? []) {
      if (covers(b, file)) continue;
      for (const link of links.get(file)!)
        if (
          (covers(b, link.target) || covers(link.target, b)) &&
          (!best || link.weight > best.weight)
        )
          best = { ...link, file };
    }
    return best;
  };
  const tells = (a: string, b: string) => {
    const [mine, theirs] = [a, b].map((path) =>
      familiesIn(filesOf.get(path) ?? []),
    );
    return [...mine!].some(
      (family) =>
        theirs!.has(family) &&
        // Silence counts only where the language's links are found at all.
        [...links].some(([file, list]) => family.test(file) && list.length),
    );
  };

  const seen = new Set<string>();
  const callers = new Map<string, number>();
  const candidates = params.edges.flatMap((edge, order) => {
    if (!places.has(edge.from) || !places.has(edge.to)) return [];
    const pair = `${edge.from} ${edge.to}`;
    if (edge.from === edge.to || seen.has(pair)) return [];
    seen.add(pair);
    const turn = callers.get(edge.from) ?? 0;
    callers.set(edge.from, turn + 1);
    const [a, b] = [places.get(edge.from)!, places.get(edge.to)!];
    const known = { ...edge, order, turn };
    if (!a || !b) {
      const file = a ?? b;
      const evidencePath =
        !edge.dashed && file && links.has(file) ? file : null;
      return [{ ...known, support: edge.dashed ? 1.5 : 3, evidencePath }];
    }
    if (covers(a, b) || covers(b, a))
      return [{ ...known, support: 2, evidencePath: links.has(a) ? a : null }];
    const link = linkBetween(a, b);
    const back = linkBetween(b, a);
    // Said by a name anyone could use, while the other clearly uses this one.
    const isReversed =
      back !== null &&
      back.weight >= WEAK_LINK &&
      (!link || (link.name !== undefined && link.weight < WEAK_LINK));
    if (link && !isReversed)
      return [
        {
          ...known,
          support: link.weight < WEAK_LINK && link.name ? 2 : 3,
          dashed: false,
          evidencePath: link.file,
        },
      ];
    // It may still be true: over HTTP, a queue, another language.
    const doubted = isReversed || back !== null || tells(a, b);
    return [
      {
        ...known,
        support: doubted ? 0 : edge.dashed ? 1.5 : 2,
        dashed: edge.dashed || doubted,
        evidencePath: null,
      },
    ];
  });
  candidates.sort(
    (a, b) => b.support - a.support || a.turn - b.turn || a.order - b.order,
  );

  const kept: typeof candidates = [];
  const joined = new Set<string>();
  const keep = (edge: (typeof candidates)[number]) => {
    kept.push(edge);
    joined.add(edge.from).add(edge.to);
  };
  const isLoose = (edge: WrittenEdge) =>
    !joined.has(edge.from) || !joined.has(edge.to);
  for (const edge of candidates)
    if (edge.support > 0 && kept.length < MAX_EDGES) keep(edge);
  for (const edge of candidates)
    if (
      isLoose(edge) &&
      !kept.includes(edge) &&
      kept.length < MAX_EDGES_WITH_LOOSE_ENDS
    )
      if (edge.support > 0) keep(edge);
  // Parts nothing joins yet, by a call the code shows between them.
  const joinParts = () => {
    const parts = new Map(nodes.map(({ id }) => [id, id]));
    const partOf = (id: string): string => {
      const above = parts.get(id)!;
      return above === id ? id : partOf(above);
    };
    for (const { from, to } of kept) parts.set(partOf(from), partOf(to));
    const calls = nodes
      .flatMap((from) =>
        nodes.flatMap((to) => {
          if (!from.path || !to.path || partOf(from.id) === partOf(to.id))
            return [];
          const link = linkBetween(from.path, to.path);
          const label = link && toVerb(link);
          return label ? [{ from: from.id, to: to.id, link, label }] : [];
        }),
      )
      .sort((a, b) => b.link.weight - a.link.weight);
    for (const { from, to, link, label } of calls) {
      if (kept.length >= MAX_EDGES_WITH_LOOSE_ENDS) return;
      if (partOf(from) === partOf(to)) continue;
      parts.set(partOf(from), partOf(to));
      keep({
        from,
        to,
        label,
        dashed: false,
        evidencePath: link.file,
        support: 1,
        turn: 0,
        order: params.edges.length + kept.length,
      });
    }
  };
  joinParts();
  for (const edge of candidates)
    if (
      edge.support === 0 &&
      isLoose(edge) &&
      kept.length < MAX_EDGES_WITH_LOOSE_ENDS
    )
      keep(edge);
  return kept
    .sort((a, b) => a.order - b.order)
    .map(({ from, to, label, dashed, evidencePath }) => ({
      from,
      to,
      label,
      dashed,
      evidencePath,
    }));
}
