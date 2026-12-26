// Finding names in source, without a model: which part of a long file to show
// for the names asked about, and on which line a name that was cited is.

const DEFINES =
  /^\s*(?:@\w+\s+)?(?:(?:export|default|public|private|protected|internal|static|final|abstract|async|override|virtual|inline|extern|unsafe|pub(?:\([^)]*\))?|open|suspend|sealed|partial|const|constexpr|declare|readonly)\s+)*(?:function\*?|func|fun|def|defp|defmodule|defmacro|class|struct|interface|type|enum|trait|impl|fn|module|namespace|protocol|extension|object|record|union|typedef|const|let|var|val|macro_rules!|#define|sub|local\s+function)\b/;
// "int processCommand(client *c) {", "Foo::bar() {", "  handle(req) {"
const C_LIKE = /^[\w$~*&<>:,[\]\s]*\b[\w$~]+\s*\([^;]*$/;
// Not each "const x =" inside a body.
const DEFINES_NAMED =
  /\b(?:function|func|fun|def|class|struct|interface|enum|trait|impl|fn|protocol|object|record)\b|[({]\s*$/;
const STATEMENT =
  /^\s*(?:if|for|while|switch|return|else|catch|await|throw|new|case|do|yield|elif|with)\b/;
const COMMENT = /^\s*(?:\/\/|\/?\*|#(?!define|\[)|--|;;|"""|''')/;
const IMPORT =
  /^\s*(?:import|from|use|using|require|#include|package|export\s*\{)\b/;

function isDefinition(line: string): boolean {
  if (COMMENT.test(line) || STATEMENT.test(line)) return false;
  return (
    DEFINES.test(line) ||
    (C_LIKE.test(line) && !/[=.]\s*[\w$]+\s*\(/.test(line))
  );
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "Server.ServeHTTP()" as Server and ServeHTTP, "(*Foo).Bar" and "a::b" too. */
export function namesIn(name: string): string[] {
  return (
    name
      .replace(/(?<=[\w$])\([^)]*\)\s*$/, "")
      .match(/[\p{L}\p{N}_$@-]+[!?]?/gu) ?? []
  );
}

const TYPE =
  /^\s*(?:(?:export|default|public|private|protected|internal|static|final|abstract|sealed|partial|open|data|pub(?:\([^)]*\))?|unsafe)\s+)*(?:class|struct|interface|type|enum|trait|impl|module|namespace|protocol|extension|object|record|defmodule)\b/;

/**
 * How surely a line that has the name defines it: 0 a comment or an import, 1
 * a use, 2 a prototype, up to 5 a definition in the type it is said to be in.
 */
function definitions(text: string, name: string) {
  const names = namesIn(name);
  const wanted = names.at(-1) ?? "";
  if (wanted.length < 2) return [];
  const word = (of: string) =>
    new RegExp(`(?<![\\w$])${escaped(of)}(?![\\w$])`);
  const isWanted = word(wanted);
  const owner = names.length > 1 ? word(names.at(-2)!) : null;
  const keyword = new RegExp(
    `(?:function\\*?|func(?:\\s*\\([^)]*\\))?|fun|defp?|class|struct|interface|type|enum|trait|fn|module|namespace|protocol|object|record|const|let|var|val|define|defmodule|macro)\\s+(?:[\\w$.]+\\.)?${escaped(wanted)}(?![\\w$])`,
  );
  const typed = new RegExp(`^[\\w$~*&<>:,\\s]*?${escaped(wanted)}(?![\\w$])`);
  // "run(" on a line of its own is a call; "int run(" and "run() {" are not.
  const bare = new RegExp(`^\\s*${escaped(wanted)}\\s*\\(`);
  let isInOwner = false;
  return text.split("\n").flatMap((line, index) => {
    if (owner && TYPE.test(line)) isInOwner = owner.test(line);
    if (!isWanted.test(line)) return [];
    let worth = 1;
    if (COMMENT.test(line) || IMPORT.test(line)) worth = 0;
    else if (isDefinition(line)) {
      const ends = /;\s*$/.test(line);
      if (keyword.test(line)) worth = 3.5;
      else if (typed.test(line) && !(bare.test(line) && !/\{\s*$/.test(line)))
        worth = 3;
      if (ends && worth > 1) worth = 2;
    }
    if (worth > 1 && (isInOwner || owner?.test(line))) worth += 2;
    return [{ line: index + 1, worth }];
  });
}

/**
 * The line a name is on, counted from 1: where it is defined (in the type it
 * is said to belong to, when several have one), else where it is first used.
 * Null when the file does not have it.
 */
export function lineOf(text: string, name: string): number | null {
  return linesOf(text, name)[0] ?? null;
}

/** What a file defines, a line each, in order. */
export function outlineOf(text: string, most: number): string[] {
  return text
    .split("\n")
    .flatMap((line, index) =>
      line.length < 300 && isDefinition(line) && DEFINES_NAMED.test(line)
        ? [`${index + 1}: ${line.trim().slice(0, 100)}`]
        : [],
    )
    .slice(0, most);
}

/** Whether a file defines a name, and does not only use it. */
export function defines(text: string, name: string): boolean {
  return definitions(text, name).some(({ worth }) => worth > 1);
}

/** The same with every overload: all the lines as good as the best one. */
export function linesOf(text: string, name: string): number[] {
  const found = definitions(text, name);
  const best = Math.max(...found.map(({ worth }) => worth));
  const lines = found.filter(({ worth }) => worth === best);
  return (best > 1 ? lines : lines.slice(0, 1)).map(({ line }) => line);
}

const HEAD_LINES = 25;
const BODY_LINES = 220;

/** How many lines a definition runs, up to the next one beside it. */
function bodyLength(lines: readonly string[], from: number): number {
  const indent = (line: string) => line.search(/\S/);
  const own = indent(lines[from]!);
  for (let count = 1; count < BODY_LINES; count++) {
    const line = lines[from + count];
    if (line === undefined) return count;
    if (line.trim() && indent(line) <= own && isDefinition(line)) return count;
  }
  return BODY_LINES;
}

const LEAD_LINES = 14;

/**
 * A definition as it is written, to its end, with the comment above it: what
 * it does in every branch. One longer than `budget` keeps its start and end.
 */
export function wholeDefinition(
  text: string,
  /** Its line, as lineOf gives it. */
  definedAt: number,
  budget: number,
): { text: string; line: number } {
  const lines = text.split("\n");
  const at = definedAt - 1;
  const indent = (line: string) => line.search(/\S/);
  const own = indent(lines[at]!);
  let start = at;
  while (
    start > 0 &&
    at - start < LEAD_LINES &&
    (COMMENT.test(lines[start - 1]!) || /^\s*[@[]/.test(lines[start - 1]!))
  )
    start--;
  let end = at + 1;
  for (; end < lines.length; end++) {
    const line = lines[end]!;
    if (!line.trim() || indent(line) > own) continue;
    // "}", "end" and "});" close it; "{", ") {" and "#ifdef" do not.
    if (/^\s*(?:\}|end\b)/.test(line)) {
      end++;
      break;
    }
    if (!/^\s*(?:[{)\]#]|where\b|\w+:$)/.test(line)) break;
  }
  const body = lines.slice(start, end);
  let whole = body.join("\n");
  if (whole.length > budget)
    whole = `${whole.slice(0, Math.floor(budget * 0.7))}\n[...]\n${whole.slice(-Math.floor(budget * 0.28))}`;
  return { text: whole, line: start + 1 };
}

/**
 * A long file in `budget` characters: its start, what follows each of the
 * names asked for, the lines that define something, and then more code from
 * those definitions on, in order.
 */
export function excerptAround(
  text: string,
  names: readonly string[],
  budget: number,
): string {
  if (text.length <= budget) return text;
  const lines = text.split("\n");
  const kept = new Set<number>();
  let left = budget;
  const keep = (from: number, count: number) => {
    for (let at = from; at < Math.min(lines.length, from + count); at++) {
      if (kept.has(at)) continue;
      const cost = Math.min(lines[at]!.length, 300) + 1;
      if (cost > left) return;
      kept.add(at);
      left -= cost;
    }
  };
  keep(0, HEAD_LINES);
  for (const name of names) {
    const line = lineOf(text, name);
    if (line) keep(line - 1, bodyLength(lines, line - 1));
  }
  const definitions = lines.flatMap((line, index) =>
    line.length < 300 && isDefinition(line) ? [index] : [],
  );
  // A list of what the file holds, in at most a third of what is left.
  const list = left / 3;
  const before = left;
  for (const index of definitions) {
    if (before - left > list) break;
    keep(index, 1);
  }
  for (const index of definitions) keep(index, 16);
  const output: string[] = [];
  let previous = -1;
  for (const index of [...kept].sort((a, b) => a - b)) {
    if (index !== previous + 1) output.push("[...]");
    output.push(lines[index]!.slice(0, 300));
    previous = index;
  }
  if (previous !== lines.length - 1) output.push("[...]");
  return output.join("\n");
}
