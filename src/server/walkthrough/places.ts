// Finding names in source, without a model: which part of a long file to show
// for the names asked about, and on which line a name that was cited is.

const DEFINES =
  /^\s*(?:@\w+\s+)?(?:(?:export|default|public|private|protected|internal|static|final|abstract|async|override|virtual|inline|extern|unsafe|pub(?:\([^)]*\))?|open|suspend|sealed|partial|const|constexpr|declare|readonly)\s+)*(?:function\*?|func|fun|def|defp|defmodule|defmacro|class|struct|interface|type|enum|trait|impl|fn|module|namespace|protocol|extension|object|record|union|typedef|const|let|var|val|macro_rules!|#define|sub|local\s+function)\b/;
// "int processCommand(client *c) {", "Foo::bar() {", "  handle(req) {"
const C_LIKE = /^[\w$~*&<>:,[\]\s]*\b[\w$~]+\s*\([^;]*$/;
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
 * The line a name is on, counted from 1: where it is defined (in the type it
 * is said to belong to, when several have one), else where it is first used.
 * Null when the file does not have it.
 */
export function lineOf(text: string, name: string): number | null {
  const names = namesIn(name);
  const wanted = names.at(-1) ?? "";
  if (wanted.length < 2) return null;
  const word = (of: string) =>
    new RegExp(`(?<![\\w$])${escaped(of)}(?![\\w$])`);
  const isWanted = word(wanted);
  const owner = names.length > 1 ? word(names.at(-2)!) : null;
  const defined = new RegExp(
    `(?:(?:function\\*?|func(?:\\s*\\([^)]*\\))?|fun|defp?|class|struct|interface|type|enum|trait|fn|module|namespace|protocol|object|record|const|let|var|val|define|defmodule|macro)\\s+(?:[\\w$.]+\\.)?|^[\\w$~*&<>:,\\s]*?)${escaped(wanted)}(?![\\w$])`,
  );
  let best: { line: number; worth: number } | null = null;
  let isInOwner = false;
  for (const [index, line] of text.split("\n").entries()) {
    if (owner && TYPE.test(line)) isInOwner = owner.test(line);
    if (!isWanted.test(line)) continue;
    let worth = 1;
    if (COMMENT.test(line) || IMPORT.test(line)) worth = 0;
    else if (isDefinition(line) && defined.test(line))
      // A C prototype or an abstract signature ends there.
      worth = /;\s*$/.test(line) ? 2 : 3;
    if (worth > 1 && (isInOwner || owner?.test(line))) worth += 2;
    if (!best || worth > best.worth) best = { line: index + 1, worth };
  }
  return best?.line ?? null;
}

const HEAD_LINES = 25;
const BODY_LINES = 130;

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
