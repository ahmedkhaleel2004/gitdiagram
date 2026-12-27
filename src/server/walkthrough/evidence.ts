import type { WalkthroughClaim } from "~/features/diagram/walkthrough";
import {
  defines,
  linesOf,
  namesIn,
  outlineOf,
  wholeDefinition,
} from "./places";

// What a claim is judged by: every function it cites or names, whole, and the
// lines that call them. A long file cut to its start and a few windows hid the
// branch or the caller that made a claim wrong.

const EVIDENCE_CHARACTERS = 90_000;
const DEFINITION_CHARACTERS = 16_000;
const CALLS_PER_NAME = 8;
const NAMES_PER_CLAIM = 8;
const OVERLOADS = 4;
const OUTLINE_LINES = 80;

/** A file's text on both sides of being searched many times. */
interface Searched {
  path: string;
  lines: string[];
}

/** Lines that use a name outside its own definition, with their function. */
function callsOf(
  name: string,
  files: readonly Searched[],
  definedIn: string,
): string[] {
  const escaped = name.replace(/[$]/g, "\\$&");
  const used = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
  const ignored = /^\s*(?:\/\/|\/?\*|#(?!define)|--|import\b|from\b|use\b)/;
  const found: string[] = [];
  // Its own file first: that is where the order of steps is written down.
  const ordered = [...files].sort(
    (a, b) => Number(b.path === definedIn) - Number(a.path === definedIn),
  );
  for (const { path, lines } of ordered)
    for (const [index, line] of lines.entries()) {
      if (!used.test(line) || ignored.test(line)) continue;
      found.push(`${path}:${index + 1}: ${line.trim().slice(0, 160)}`);
      if (found.length >= CALLS_PER_NAME) return found;
    }
  return found;
}

/** The names of code a claim cites or writes in backticks. */
function namedIn({ title, text, at }: WalkthroughClaim) {
  const written = [...`${title} ${text}`.matchAll(/`([^`]+)`/g)].map(
    ([, name]) => name!,
  );
  return {
    cited: at.map(({ path, name }) => ({ path, name })),
    written: written.slice(0, NAMES_PER_CLAIM),
  };
}

/** The code for a few claims, as one text. */
export function evidenceFor(
  claims: readonly WalkthroughClaim[],
  texts: ReadonlyMap<string, string>,
  /** Where a name that is only written, not cited, is looked for first. */
  shownPaths: readonly string[],
  characters = EVIDENCE_CHARACTERS,
): string {
  const wanted = new Map<string, { path: string; name: string; at: number }>();
  const want = (path: string, name: string) => {
    for (const at of linesOf(texts.get(path) ?? "", name).slice(0, OVERLOADS))
      wanted.set(`${path}:${at}`, { path, name, at });
  };
  const named = claims.map(namedIn);
  for (const { cited } of named)
    for (const { path, name } of cited) want(path, name);
  for (const { cited, written } of named)
    for (const name of written) {
      const home = [...cited.map(({ path }) => path), ...shownPaths].find(
        (path) => defines(texts.get(path) ?? "", name),
      );
      if (home) want(home, name);
    }

  const files = [...texts].map(([path, text]) => ({
    path,
    lines: text.split("\n"),
  }));
  let left = characters;
  const parts: string[] = [];
  for (const { path, name, at } of wanted.values()) {
    const { text, line } = wholeDefinition(
      texts.get(path)!,
      at,
      Math.min(left, DEFINITION_CHARACTERS),
    );
    const calls = callsOf(namesIn(name).at(-1)!, files, path);
    const part = `FILE ${path}, from line ${line}\n${text}${calls.length ? `\nUSED AT\n${calls.join("\n")}` : ""}`;
    if (part.length > left) break;
    left -= part.length;
    parts.push(part);
  }
  // So that a neighbour that fits a claim better can be seen.
  for (const path of new Set(
    [...wanted.values()].map((definition) => definition.path),
  )) {
    const part = `ALL THAT ${path} DEFINES\n${outlineOf(texts.get(path)!, OUTLINE_LINES).join("\n")}`;
    if (part.length > left) break;
    left -= part.length;
    parts.push(part);
  }
  return parts.join("\n\n");
}
