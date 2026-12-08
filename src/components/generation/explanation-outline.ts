// The stored explanation as an outline to present: headings, paragraphs,
// lists, and the two list shapes the models write most (a component with its
// path, an "A -> B" relationship) as rows. Presentation only: the stored text
// is never changed, and the Markdown twin keeps it as written.
//
// Shared by the repository readout (server) and the live notes (client).

/** A component line: "**Name** — **Path:** `src/a.py`; what it does." */
interface ComponentRow {
  name: string;
  /** The file or folder, or null for something outside the repository. */
  path: string | null;
  /** For a part outside the repository: "External", "External dependency". */
  external: string | null;
  /** The rest of the line (inline Markdown). */
  text: string;
}

/** A relationship line: "**A -> B:** what flows between them." */
interface RelationRow {
  from: string;
  to: string;
  text: string;
}

export type OutlineBlock =
  | { kind: "heading"; key: number; text: string }
  | { kind: "subheading"; key: number; text: string }
  | { kind: "paragraph"; key: number; text: string }
  | { kind: "list"; key: number; ordered: boolean; items: string[] }
  | { kind: "components"; key: number; rows: ComponentRow[] }
  | { kind: "relations"; key: number; rows: RelationRow[] };

interface ExplanationOutline {
  /** What to read, in order. */
  blocks: OutlineBlock[];
  /** Caveats about coverage and accuracy, for a quiet "Notes" disclosure. */
  notes: OutlineBlock[];
}

const HEADING = /^#{1,6}\s+(.+)$/;
const NUMBERED = /^\s*\d{1,2}[.)]\s+(.+)$/;
const BULLET = /^\s*[-*•]\s+(.+)$/;
const BOLD_LINE = /^\*\*([^*]+?)\*\*:?$/;
const LEAD_BOLD = /^\*\*([^*]+?)\*\*(.*)$/;

// A section about the analysis itself, not the code.
const CAVEAT_HEADING =
  /coverage|limitation|caveat|accuracy|uncertaint|confidence|evidence gaps?|assumption|not shown|omitted/i;
// A sentence about what the analysis saw (or did not), not about the code.
const CAVEAT_SENTENCE =
  /\b(?:unsampled|not sampled|were not sampled|was not sampled|sampled (?:excerpts?|lines|source)|(?:source |supplied |sampled |the )excerpts?|excerpts? (?:omit|show|are limited|expose)|unverified|not (?:been )?established|cannot be established|not represented|without inferring|asserted as|source index|supplied tree|not expanded here)\b/i;

const plain = (text: string) => text.replace(/\*\*/g, "").trim();
const cleanHeading = (text: string) =>
  plain(text)
    .replace(/^\d{1,2}[.)]\s+/, "")
    .replace(/[.:]\s*$/, "")
    .trim();

function componentRow(item: string): ComponentRow | null {
  const match =
    /^\*\*(.+?)\*\*\s*[—–-]+\s*(?:\*\*)?Path:?(?:\*\*)?:?\s*(.+?)(?:;\s+([\s\S]*))?$/.exec(
      item,
    );
  if (!match) return null;
  const [, name = "", where = "", text = ""] = match;
  const code = /`([^`]+)`/.exec(where)?.[1]?.trim() ?? plain(where);
  const qualifier = /\(([^)]+)\)/.exec(where)?.[1]?.trim() ?? null;
  const missing = !code || /^(?:null|none|n\/a|-|—)$/i.test(code);
  return {
    name: plain(name),
    path: missing ? null : code,
    external: missing
      ? qualifier
        ? qualifier.charAt(0).toUpperCase() + qualifier.slice(1)
        : "External"
      : null,
    text: text.trim(),
  };
}

const ARROW = /\s*(?:-->|->|→|⇒)\s*/;

function relationRow(item: string): RelationRow | null {
  // "**A -> B:** text", "**A -> B**: text" or "A -> B: text".
  const bold = /^\*\*(.+?)\*\*:?\s*([\s\S]*)$/.exec(item);
  const head = bold ? bold[1]! : item.split(/:\s/, 1)[0]!;
  let rest = bold ? bold[2]! : item.slice(head.length);
  if (!ARROW.test(head)) return null;
  const [from, ...others] = plain(head.replace(/:$/, "")).split(ARROW);
  const to = others.join(" → ");
  if (!from || !to || from.length > 90 || to.length > 90) return null;
  rest = rest.replace(/^:\s*/, "");
  return { from: from.trim(), to: to.trim(), text: rest.trim() };
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z])/);
}

interface Draft {
  heading: string | null;
  caveat: boolean;
  blocks: OutlineBlock[];
}

/**
 * `structured`: the page already lists the components and connections, so
 * component and relationship lists (and sections left empty without them)
 * are left out. `notes`: caveats move to `notes` instead of the text.
 */
export function explanationOutline(
  text: string,
  { structured = false, notes = false } = {},
): ExplanationOutline {
  const sections: Draft[] = [{ heading: null, caveat: false, blocks: [] }];
  const current = () => sections[sections.length - 1]!;
  const startSection = (heading: string, key: number) => {
    sections.push({
      heading,
      caveat: notes && CAVEAT_HEADING.test(heading),
      blocks: [{ kind: "heading", key, text: heading }],
    });
  };
  let pending: { ordered: boolean; items: [number, string][] } | null = null;
  const flush = () => {
    if (!pending) return;
    const { ordered, items } = pending;
    pending = null;
    // Consecutive items of one shape become one block.
    let run: OutlineBlock | null = null;
    for (const [key, item] of items) {
      const component = componentRow(item);
      const relation = component ? null : relationRow(item);
      const kind = component ? "components" : relation ? "relations" : "list";
      if (!run || run.kind !== kind) {
        run =
          kind === "components"
            ? { kind, key, rows: [] }
            : kind === "relations"
              ? { kind, key, rows: [] }
              : { kind: "list", key, ordered, items: [] };
        current().blocks.push(run);
      }
      if (run.kind === "components") run.rows.push(component!);
      else if (run.kind === "relations") run.rows.push(relation!);
      else if (run.kind === "list") run.items.push(item);
    }
  };
  const addItem = (ordered: boolean, key: number, item: string) => {
    if (pending && pending.ordered !== ordered) flush();
    pending ??= { ordered, items: [] };
    pending.items.push([key, item]);
  };

  for (const match of text.matchAll(/[^\n]+/g)) {
    const line = match[0].trim();
    const key = match.index;
    if (!line) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      startSection(cleanHeading(heading[1]!), key);
      continue;
    }
    const numbered = NUMBERED.exec(line);
    if (numbered) {
      // "1. **Purpose and workflow.** Text": a section, not a list item.
      const lead = LEAD_BOLD.exec(numbered[1]!.trim());
      if (lead) {
        flush();
        startSection(cleanHeading(lead[1]!), key);
        const rest = lead[2]!.replace(/^[\s.:—–-]+/, "").trim();
        if (rest)
          current().blocks.push({
            kind: "paragraph",
            key: key + 1,
            text: rest,
          });
        continue;
      }
      addItem(true, key, numbered[1]!.trim());
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      addItem(false, key, bullet[1]!.trim());
      continue;
    }
    flush();
    const boldLine = BOLD_LINE.exec(line);
    if (boldLine) {
      current().blocks.push({
        kind: "subheading",
        key,
        text: cleanHeading(boldLine[1]!),
      });
      continue;
    }
    current().blocks.push({ kind: "paragraph", key, text: line });
  }
  flush();

  const blocks: OutlineBlock[] = [];
  const caveats: OutlineBlock[] = [];
  for (const section of sections) {
    let kept = section.blocks.filter(
      (block) =>
        !structured ||
        (block.kind !== "components" && block.kind !== "relations"),
    );
    // A section heading with nothing left under it goes. A bold line with
    // nothing under it was emphasis, not a label: it stays, as a paragraph.
    kept = kept.flatMap((block, index): OutlineBlock[] => {
      if (block.kind !== "subheading" && block.kind !== "heading")
        return [block];
      const next = kept
        .slice(index + 1)
        .find((other) => other.kind !== "subheading");
      if (Boolean(next) && next!.kind !== "heading") return [block];
      if (block.kind === "heading") return [];
      // A label over lists the page shows elsewhere goes with them.
      const at = section.blocks.indexOf(block);
      const labelled = section.blocks
        .slice(at + 1)
        .find((other) => other.kind !== "subheading");
      if (labelled && labelled.kind !== "heading") return [];
      return [{ kind: "paragraph", key: block.key, text: `**${block.text}**` }];
    });
    if (section.caveat) {
      caveats.push(...kept.filter((block) => block.kind !== "heading"));
      continue;
    }
    for (const block of kept) {
      if (!notes || block.kind !== "paragraph") {
        blocks.push(block);
        continue;
      }
      const parts = sentences(block.text);
      const keep = parts.filter((part) => !CAVEAT_SENTENCE.test(part));
      const moved = parts.filter((part) => CAVEAT_SENTENCE.test(part));
      if (keep.length) blocks.push({ ...block, text: keep.join(" ") });
      if (moved.length)
        caveats.push({
          kind: "paragraph",
          key: block.key,
          text: moved.join(" "),
        });
    }
  }
  // A heading left last, or with only another heading after it, goes.
  const readable = blocks.filter(
    (block, index) =>
      block.kind !== "heading" ||
      (blocks[index + 1] !== undefined &&
        blocks[index + 1]!.kind !== "heading"),
  );
  // A single heading over the opening text adds nothing to the page's own.
  const headings = readable.filter((block) => block.kind === "heading");
  if (headings.length === 1 && readable[0]?.kind === "heading")
    readable.shift();
  return { blocks: readable, notes: caveats };
}

// A phone shows the overview's opening (this many text blocks, or about this
// much text) until asked for the rest.
const OPENING_BLOCKS = 2;
const OPENING_CHARS = 520;

function blockLength(block: OutlineBlock): number {
  switch (block.kind) {
    case "heading":
    case "subheading":
    case "paragraph":
      return block.text.length;
    case "list":
      return block.items.join(" ").length;
    case "components":
    case "relations":
      return JSON.stringify(block.rows).length;
  }
}

/**
 * The index of the first block a phone holds back, or null when what would
 * be held back is too little to be worth a "Read the whole overview".
 */
export function openingEnd(blocks: OutlineBlock[]): number | null {
  let shown = 0;
  let chars = 0;
  for (const [index, block] of blocks.entries()) {
    if (shown >= OPENING_BLOCKS || (shown > 0 && chars >= OPENING_CHARS)) {
      const rest = blocks
        .slice(index)
        .reduce((total, other) => total + blockLength(other), 0);
      return rest > 240 ? index : null;
    }
    if (block.kind !== "heading" && block.kind !== "subheading") shown += 1;
    chars += blockLength(block);
  }
  return null;
}
