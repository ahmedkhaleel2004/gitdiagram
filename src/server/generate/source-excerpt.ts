/** Marks code left out of an excerpt. Omissions never imply absent behavior. */
const OMITTED = "[...]";

/** A notebook's code cells and headings, without outputs or metadata. */
export function readNotebook(text: string): string {
  const { cells } = JSON.parse(text) as {
    cells?: Array<{ cell_type?: string; source?: string | string[] }>;
  };
  return (cells ?? [])
    .map(({ cell_type, source }) => {
      const body = Array.isArray(source) ? source.join("") : (source ?? "");
      if (cell_type === "code") return body;
      // Set apart from a "# comment", which is dropped from an excerpt.
      const heading = /^#+[\t ]*(.+)$/m.exec(body)?.[1];
      return heading ? `#! ${heading}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

/** The first match at or after a place, for places that only move forward. */
function finder(text: string, pattern: RegExp) {
  let found: RegExpExecArray | null | undefined;
  return (from: number) => {
    if (found === undefined || (found && found.index < from)) {
      pattern.lastIndex = from;
      found = pattern.exec(text);
    }
    return found;
  };
}

/**
 * Replaces what goes from an opening to the closing found for it, if any. One
 * search for a closing serves every opening before it, so the work grows with
 * the text and no faster.
 */
function replaceSpans(
  text: string,
  opening: RegExp,
  closingOf: (opening: RegExpExecArray, from: number) => RegExpExecArray | null,
  write: (
    opening: RegExpExecArray,
    from: number,
    closing: RegExpExecArray,
  ) => string = () => "",
): string {
  let kept = "";
  let done = 0;
  for (let match; (match = opening.exec(text));) {
    const from = opening.lastIndex;
    const closing = closingOf(match, from);
    if (!closing) {
      opening.lastIndex = match.index + 1;
      continue;
    }
    kept += text.slice(done, match.index) + write(match, from, closing);
    done = opening.lastIndex = closing.index + closing[0].length;
  }
  return kept + text.slice(done);
}

/** The next `closing` for replaceSpans, when it is near enough. */
function closedWithin(text: string, closing: RegExp, most: number) {
  const next = finder(text, closing);
  return (_: unknown, from: number) => {
    const found = next(from);
    return found && found.index - from <= most ? found : null;
  };
}

/** A page's structure: ids, links, scripts and words, without its styling. */
function condensePage(text: string): string {
  const styleEnd = closedWithin(text, /<\/style>/gi, 60_000);
  const svgEnd = closedWithin(text, /<\/svg>/gi, 60_000);
  const plain = replaceSpans(
    text,
    /<(style|svg)\b[^>]{0,2000}>/gi,
    (opening, from) =>
      (opening[1]!.toLowerCase() === "svg" ? svgEnd : styleEnd)(opening, from),
  );
  return replaceSpans(plain, /<!--/g, closedWithin(plain, /-->/g, 8_000))
    .replace(
      /\s(?:class|style|alt|width|height|rel|target|aria-[a-z]+|data-[\w-]+)="[^"]{0,2000}"/gi,
      "",
    )
    .replace(/<\/(?!form|script|section)[a-z0-9]+>/gi, "")
    .replace(/<(?:div|span|i|b|br|p|li|ul|ol|strong|em|small)\s*\/?>/gi, " ")
    .replace(/[\t ]+/g, " ");
}

/** A document's outline: its headings, each with its first line. */
function condenseDocument(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim());
  return lines
    .filter(
      (line, index) =>
        /^#/.test(line) || index < 3 || /^#/.test(lines[index - 1]!),
    )
    .map((line) => line.slice(0, 160))
    .join("\n");
}

const HASH_COMMENTS = /^[\t ]*#(?!!).*$/gm;
const MAX_COMMENT = 8_000;

/** With only the first line of each docstring, as a comment. */
function shortenDocstrings(text: string): string {
  const nextLine = finder(text, /\n/g);
  const double = finder(text, /"""[\t ]*$/gm);
  const single = finder(text, /\'\'\'[\t ]*$/gm);
  const lineEnd = (from: number) => nextLine(from)?.index ?? text.length;
  return replaceSpans(
    text,
    /^([\t ]*)[rbu]?("""|\'\'\')/gm,
    (opening, from) => {
      const closing = (opening[2] === '"""' ? double : single)(from);
      return closing && closing.index - lineEnd(from) - 1 <= MAX_COMMENT
        ? closing
        : null;
    },
    (opening, from, closing) => {
      const end = Math.min(lineEnd(from), closing.index);
      const first = text.slice(from, end).trim();
      return first ? `${opening[1]}# ${first}` : "";
    },
  );
}

/** A file's code without blank lines and comments, and with only the first
 * line of a Python docstring: they are a quarter of a typical file, and the
 * model is asked about calls. */
export function condenseSource(text: string, path: string): string {
  if (/\.html?$/i.test(path)) text = condensePage(text);
  if (/\.(?:mdx?|markdown|rmd|qmd|rst|adoc|tex)$/i.test(path))
    return condenseDocument(text);
  const code = /\.(?:py|rb|exs?|ipynb|sh|bash|zsh|ps1|jl|r)$/i.test(path)
    ? shortenDocstrings(text.replace(HASH_COMMENTS, ""))
    : replaceSpans(
        text,
        /^[\t ]*\/\*/gm,
        closedWithin(text, /\*\/[\t ]*$/gm, MAX_COMMENT),
      ).replace(/^[\t ]*\/\/.*$/gm, "");
  return code
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
    .join("\n");
}

/** Preserve verbatim windows around architecture-bearing code.
 * Large service files often put initialization in the middle, beyond a simple
 * head/tail excerpt. Omissions are explicit and never imply absent behavior. */
export function excerptSource(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const lines = text.split("\n");
  const importedNames = new Set<string>();
  const imports: Array<{ names: string[]; source: string }> = [];
  for (const match of text.matchAll(
    /^[\t ]*import\s*\{([^{}]+)\}\s*from\s*["']([^"']+)["']/gm,
  )) {
    const names: string[] = [];
    for (const entry of match[1]!.split(",")) {
      if (/^\s*type\s/.test(entry)) continue;
      const name = entry
        .trim()
        .replace(/^type\s+/, "")
        .split(/\sas\s+/)
        .at(-1);
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) {
        importedNames.add(name);
        names.push(name);
      }
    }
    imports.push({ names, source: match[2]! });
  }
  for (const match of text.matchAll(
    /^[\t ]*import\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/gm,
  )) {
    importedNames.add(match[1]!);
    imports.push({ names: [match[1]!], source: match[2]! });
  }
  const importBudget = imports.length
    ? Math.min(1000, Math.floor(budget / 4))
    : 0;
  const excerptBudget = budget - importBudget;
  const references = (line: string) => [
    // Each word is read whole, and once.
    ...[...line.matchAll(/(?<![\w$])[\w$]+(?=\s*\()/g)].flatMap(
      ([word]) => /\b[A-Za-z_$][\w$]*/.exec(word) ?? [],
    ),
    ...[...line.matchAll(/<([A-Z][\w$]*)(?=[\s/>])/g)].map(
      (match) => match[1]!,
    ),
  ];
  const callsImportedFunction = (line: string) =>
    references(line).some((name) => importedNames.has(name));
  const windows: Array<{ start: number; end: number; score: number }> = [
    { start: 0, end: Math.min(8, lines.length), score: 100 },
  ];
  lines.forEach((line, index) => {
    if (
      /(?:constructor\s*\(|\b(?:onCreate|__init__|main|setup|initialize|wsgi_app|full_dispatch_request|dispatch_request|handle_request|get_request_handler|run_endpoint_function|ServeHTTP|create_app|POST|GET|PUT|DELETE|PATCH)\s*\(|func\s+New\w*\s*\()/i.test(
        line,
      )
    ) {
      windows.push({
        start: Math.max(0, index - 2),
        end: Math.min(lines.length, index + 14),
        score: 90,
      });
    } else if (callsImportedFunction(line)) {
      const operation =
        /\b(?:await\s+)?(?:generate|compile|parse|render|search|retrieve|execute|query|encode|decode|serialize|dispatch|resolve|process|transform|load|save|persist|fetch|read|write)\w*\s*\(/i.test(
          line,
        );
      const bookkeeping =
        /(?:audit|timeline|telemetry|timing|quota|cancell|pricing|estimate|abort)/i.test(
          line,
        );
      windows.push({
        start: Math.max(0, index - 1),
        end: Math.min(lines.length, index + 7),
        score: bookkeeping
          ? 35
          : operation || /\bawait\s+\w+\s*\(|<[A-Z][\w$]*[\s/>]/.test(line)
            ? 110
            : 65,
      });
    } else if (
      /(?:\bnew\s+[A-Z]\w*|\bawait\s+|\.\s*(?:run|start|connect|register|dispatch|include|query|execute|invoke|create|index|retrieve|fetch|publish|send|add|use|mount)\w*\s*\()/i.test(
        line,
      )
    ) {
      windows.push({
        start: Math.max(0, index - 2),
        end: Math.min(lines.length, index + 5),
        score: 50,
      });
    }
  });
  // Sample across the file when architectural call sites are not recognizable
  // in its language, rather than pretending the unsampled body was inspected.
  for (let index = 0; index < lines.length; index += 30)
    windows.push({
      start: index,
      end: Math.min(lines.length, index + 20),
      score: 10,
    });
  const selected = new Set<number>();
  const regions = new Map<number, number>();
  let characters = 0;
  // Spread windows across the file. A score tie must not spend the entire
  // budget on early setup while hiding the actual workflow near the bottom.
  const regionFor = (start: number) =>
    Math.min(7, Math.floor((start / lines.length) * 8));
  const buckets = Array.from({ length: 8 }, () => [] as typeof windows);
  for (const window of windows) buckets[regionFor(window.start)]!.push(window);
  for (const bucket of buckets)
    bucket.sort((a, b) => b.score - a.score || a.start - b.start);
  const cursors = Array<number>(8).fill(0);
  while (true) {
    let bestRegion = -1;
    let bestPriority = -Infinity;
    for (let region = 0; region < buckets.length; region++) {
      const candidate = buckets[region]![cursors[region]!];
      if (!candidate) continue;
      const priority = candidate.score - 45 * (regions.get(region) ?? 0);
      if (priority > bestPriority) {
        bestRegion = region;
        bestPriority = priority;
      }
    }
    if (bestRegion === -1) break;
    const window = buckets[bestRegion]![cursors[bestRegion]!]!;
    cursors[bestRegion]!++;
    const missing = Array.from(
      { length: window.end - window.start },
      (_, i) => window.start + i,
    ).filter((index) => !selected.has(index));
    if (!missing.length) continue;
    const size =
      missing.reduce((sum, index) => sum + lines[index]!.length + 1, 0) + 4;
    if (characters + size > excerptBudget) continue;
    for (const index of missing) selected.add(index);
    characters += size;
    const region = regionFor(window.start);
    regions.set(region, (regions.get(region) ?? 0) + 1);
  }
  if (!selected.size)
    return `${text.slice(0, Math.max(0, budget - 40))}\n[remaining source omitted]`;
  const output: string[] = [];
  let previous = -2;
  for (const index of [...selected].sort((a, b) => a - b)) {
    if (index !== previous + 1) output.push(OMITTED);
    output.push(lines[index]!);
    previous = index;
  }
  output.push(OMITTED);
  const excerpt = output.join("\n");
  const calledNames = new Set(references(excerpt));
  const declarations: string[] = [];
  let importCharacters = 80;
  for (const entry of imports) {
    const names = entry.names.filter((name) => calledNames.has(name));
    if (!names.length) continue;
    const binding = `${names.join(", ")} from ${JSON.stringify(entry.source)}`;
    if (importCharacters + binding.length + 1 > importBudget) continue;
    declarations.push(binding);
    importCharacters += binding.length + 1;
  }
  // Preserve binding provenance when a selected call's import declaration is
  // outside its window. These are local binding names and literal module
  // specifiers from source declarations, not inferred calls or resolved paths.
  const provenance = declarations.length
    ? `[import bindings for calls below]\n${declarations.join("\n")}\n`
    : "";
  return `${provenance}${excerpt}`.slice(0, budget);
}
