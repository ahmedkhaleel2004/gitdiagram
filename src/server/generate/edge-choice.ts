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
  /** The files and folders it stands for; none for something outside the repository. */
  paths: readonly string[];
}

export type FileLinks = ReadonlyMap<string, readonly FileLink[]>;

// Scripts start each other and pages link to each other in ways no link shows.
const LOOSELY_JOINED =
  /^\.(?:sh|bash|zsh|ps1|bat|html?|md|mdx|ipynb|sql|css)$/i;

// A reader follows about this many arrows; the best supported ones are kept.
const MAX_EDGES = 28;
const MAX_EDGES_WITH_LOOSE_ENDS = 36;
const MAX_UNSEEN = 4;
// Names of the other file used often enough that it is no coincidence.
const CLEAR_USE = 3;
// More arrows into one part than this say only that everything uses it.
const MAX_EDGES_INTO = 6;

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
function toVerb(link: SeenLink): string | null {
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

interface SeenLink extends FileLink {
  file: string;
}

interface Candidate extends GroundedEdge {
  /** How much speaks for it; 0 is only the model's word. */
  support: number;
  /** How much the code of one leans on the other. */
  strength: number;
  /** Its place in the answer, and among its caller's arrows. */
  order: number;
  turn: number;
}

/** What the files of one place use of another's. */
interface Use {
  /** The surest link. */
  link: SeenLink;
  /** The link that says most of what for. */
  named: SeenLink;
  strength: number;
}

/**
 * Who uses whom among the places of a diagram. A file belongs to the closest
 * place around it: what a folder's own node uses is not also used by the folder.
 */
function linkPlaces(
  places: ReadonlyMap<string, readonly string[]>,
  links: FileLinks,
) {
  const owners = new Map<string, string>();
  for (const [place, paths] of places)
    for (const path of paths) if (!owners.has(path)) owners.set(path, place);
  const ownerOf = (path: string): string | undefined => {
    for (
      let at = path;
      at;
      at = at.slice(0, Math.max(0, at.lastIndexOf("/")))
    ) {
      const found = owners.get(at);
      if (found) return found;
    }
    return undefined;
  };
  const files = new Map<string, string[]>();
  const uses = new Map<string, Map<string, Use>>();
  for (const [file, list] of links) {
    const from = ownerOf(file);
    if (!from) continue;
    const own = files.get(from);
    if (own) own.push(file);
    else files.set(from, [file]);
    for (const link of list) {
      const to = ownerOf(link.target);
      // A folder that could not be opened further proves nothing of what is in it.
      if (!to || to === from) continue;
      const known = uses.get(from) ?? new Map<string, Use>();
      uses.set(from, known);
      const seen = { ...link, file };
      const use = known.get(to);
      if (!use) {
        known.set(to, { link: seen, named: seen, strength: link.strength });
        continue;
      }
      use.strength += link.strength;
      if (link.weight > use.link.weight) use.link = seen;
      const [says, said] = [toVerb(seen), toVerb(use.named)];
      if (
        (says && !said) ||
        (!says === !said && link.strength > use.named.strength)
      )
        use.named = seen;
    }
  }
  return {
    filesOf: (place: string) => files.get(place) ?? [],
    between: (a: string, b: string) => uses.get(a)?.get(b),
  };
}

/**
 * Of the arrows a model wrote, the ones to draw. The code was read whole, so
 * it says which are true: of the arrows where the caller's file uses the other
 * one, a reviewer found 1 in 100 wrong; where only the other uses the caller,
 * or neither does, 12 to 22 (experiments/diagram-map). Those are never drawn. A
 * part the model left apart is joined by a call the code shows.
 */
export function chooseEdges(params: {
  nodes: readonly MapNode[];
  edges: readonly WrittenEdge[];
  links: FileLinks;
  /** The folders of the programs and packages the repository holds. */
  projects: readonly string[];
}): GroundedEdge[] {
  const { nodes, links } = params;
  // Two parts of one file are one place.
  const placeOf = new Map(nodes.map(({ id, paths }) => [id, paths.join("\n")]));
  const projects = [...params.projects].sort((a, b) => b.length - a.length);
  const projectOf = (path: string) =>
    projects.find(
      (root) => !root || path === root || path.startsWith(`${root}/`),
    ) ?? "";
  /** The packages other packages import: what they do not say, they do not do. */
  const libraries = new Set<string>();
  if (projects.length > 1)
    for (const [file, list] of links) {
      const mine = projectOf(file);
      for (const { target } of list) {
        const theirs = projectOf(target);
        if (theirs !== mine) libraries.add(theirs);
      }
    }
  const { filesOf, between } = linkPlaces(
    new Map(
      nodes.flatMap(({ paths }) =>
        paths.length ? [[paths.join("\n"), paths] as const] : [],
      ),
    ),
    links,
  );
  const speaking = FAMILIES.filter((family) =>
    // Silence counts only where the language's links are found at all.
    [...links].some(([file, list]) => family.test(file) && list.length),
  );
  const extensionsOf = (place: string) =>
    new Set(filesOf(place).map((file) => file.slice(file.lastIndexOf("."))));
  /** Whether one of them would show it if it used the other. */
  const tells = (a: string, b: string) => {
    // Ruby and C say less, but two files of theirs do not talk over the wire.
    const [ends, others] = [extensionsOf(a), extensionsOf(b)];
    const [end = ""] = ends;
    if (
      ends.size === 1 &&
      others.size === 1 &&
      others.has(end) &&
      !LOOSELY_JOINED.test(end)
    )
      return true;
    const [mine, theirs] = [familiesIn(filesOf(a)), familiesIn(filesOf(b))];
    return speaking.some((family) => mine.has(family) && theirs.has(family));
  };

  const seen = new Set<string>();
  const callers = new Map<string, number>();
  const candidates = params.edges.flatMap((edge, order): Candidate[] => {
    const [a, b] = [placeOf.get(edge.from), placeOf.get(edge.to)];
    if (a === undefined || b === undefined) return [];
    const pair = `${edge.from} ${edge.to}`;
    if (edge.from === edge.to || seen.has(pair)) return [];
    seen.add(pair);
    const turn = callers.get(edge.from) ?? 0;
    callers.set(edge.from, turn + 1);
    const known = { ...edge, order, turn, strength: 0 };
    if (!a || !b) {
      const file = (a || b).split("\n")[0]!;
      const evidencePath = !edge.dashed && links.has(file) ? file : null;
      return [{ ...known, support: edge.dashed ? 1.5 : 3, evidencePath }];
    }
    if (a === b)
      return [{ ...known, support: 2, evidencePath: filesOf(a)[0] ?? null }];
    const use = between(a, b);
    const back = between(b, a);
    // Said by a name anyone could use, or hardly, while the other clearly and
    // much more uses this one.
    const isReversed =
      back !== undefined &&
      back.link.weight >= WEAK_LINK &&
      (!use ||
        back.strength > 6 * use.strength ||
        (use.link.name !== undefined && use.link.weight < WEAK_LINK));
    if (use && !isReversed) {
      const isSure =
        use.strength > 0 && (!back || back.strength < 3 * use.strength);
      return [
        {
          ...known,
          strength: use.strength,
          support: isSure ? 3 : 1.5,
          dashed: false,
          evidencePath: use.link.file,
        },
      ];
    }
    if (use || back) return [];
    const unseen = { ...known, dashed: true, support: 0, evidencePath: null };
    // Two programs can only talk over the wire. Two parts of one, or a program and
    // a library, would show it.
    const [mine, theirs] = [projectOf(a), projectOf(b)];
    const isApart =
      mine !== theirs && !libraries.has(mine) && !libraries.has(theirs);
    const isUnread = !filesOf(a).length || !filesOf(b).length;
    if (!isApart && (isUnread || tells(a, b))) return [unseen];
    return [{ ...known, support: isApart ? 2.5 : 2, evidencePath: null }];
  });
  // A caller's first arrows say more than its last, and one more arrow into a
  // part that many use says least.
  const wanted = new Map<string, number>();
  for (const { to } of candidates) wanted.set(to, (wanted.get(to) ?? 0) + 1);
  const worth = ({ support, turn, to }: Candidate) =>
    support - 0.4 * turn - 0.4 * Math.log2(wanted.get(to)!);
  candidates.sort((a, b) => worth(b) - worth(a) || a.order - b.order);

  const kept: Candidate[] = [];
  const joined = new Set<string>();
  const into = new Map<string, number>();
  const keep = (edge: Candidate) => {
    kept.push(edge);
    into.set(edge.to, (into.get(edge.to) ?? 0) + 1);
    joined.add(edge.from).add(edge.to);
  };
  const isLoose = ({ from, to }: Pick<WrittenEdge, "from" | "to">) =>
    !joined.has(from) || !joined.has(to);
  /** The arrow a call in the code would make. */
  const shown = (from: string, to: string, label: string, use: Use) => ({
    from,
    to,
    label,
    dashed: false,
    evidencePath: use.named.file,
    strength: use.strength,
    support: 1,
    turn: 0,
    order: params.edges.length + kept.length,
  });
  const calls = nodes
    .flatMap((from) =>
      nodes.flatMap((to) => {
        const use = between(placeOf.get(from.id)!, placeOf.get(to.id)!);
        return use ? [{ from: from.id, to: to.id, ...use }] : [];
      }),
    )
    .sort((a, b) => b.strength - a.strength);

  // First the arrows that lead the reader from where it starts to every part.
  // A person starts it, or whoever the model wrote first. The path often runs
  // where no import shows it (a table of handlers, a callback, a watch): what
  // the model says there is drawn dashed.
  const first = params.edges.find(({ from }) => placeOf.has(from))?.from;
  const reached = new Set(
    nodes.flatMap(({ id, paths }) =>
      id === first ||
      (!paths.length && candidates.some(({ from }) => from === id))
        ? [id]
        : [],
    ),
  );
  let unseen = 0;
  while (kept.length < MAX_EDGES_WITH_LOOSE_ENDS) {
    const next = candidates.find(
      ({ from, to, support }) =>
        reached.has(from) &&
        !reached.has(to) &&
        (support > 0 || unseen < MAX_UNSEEN),
    );
    if (!next) break;
    if (next.support === 0) unseen++;
    keep(next);
    reached.add(next.to);
  }

  // Then the others, the best first. Of two arrows between the same parts one is
  // enough: the one that leads on, or the one the code leans on much more.
  const isTurnedAround = (edge: Candidate) => {
    const isOpposite = (other: Candidate) =>
      other.from === edge.to && other.to === edge.from;
    if (kept.some(isOpposite)) return true;
    const other = candidates.find(isOpposite);
    if (!other) return false;
    const [more, less] =
      edge.strength > other.strength ? [edge, other] : [other, edge];
    return more.strength > 3 * less.strength
      ? edge !== more
      : edge.order > other.order;
  };
  const others = candidates.filter(
    (edge) => edge.support > 0 && !kept.includes(edge),
  );
  for (const edge of others)
    if (
      kept.length < MAX_EDGES &&
      ((into.get(edge.to) ?? 0) < MAX_EDGES_INTO || !joined.has(edge.from)) &&
      !isTurnedAround(edge)
    )
      keep(edge);
  for (const edge of others)
    if (isLoose(edge) && kept.length < MAX_EDGES_WITH_LOOSE_ENDS) keep(edge);

  // Parts nothing joins yet, by a call the code shows between them.
  const parts = new Map(nodes.map(({ id }) => [id, id]));
  const partOf = (id: string): string => {
    const above = parts.get(id)!;
    return above === id ? id : partOf(above);
  };
  for (const { from, to } of kept) parts.set(partOf(from), partOf(to));
  const join = (labelOf: (call: (typeof calls)[number]) => string | null) => {
    for (const call of calls) {
      if (kept.length >= MAX_EDGES_WITH_LOOSE_ENDS) return;
      const { from, to, strength } = call;
      if (strength < CLEAR_USE || partOf(from) === partOf(to)) continue;
      const label = labelOf(call);
      if (!label) continue;
      parts.set(partOf(from), partOf(to));
      keep(shown(from, to, label, call));
    }
  };
  join(({ named }) => toVerb(named));
  // What the model knows of a part and the code neither shows nor denies.
  for (const edge of candidates)
    if (
      edge.support === 0 &&
      isLoose(edge) &&
      kept.length < MAX_EDGES_WITH_LOOSE_ENDS
    ) {
      parts.set(partOf(edge.from), partOf(edge.to));
      keep(edge);
    }
  // Better said plainly than left out.
  join((call) => (isLoose(call) ? (toVerb(call.named) ?? "uses") : null));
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
