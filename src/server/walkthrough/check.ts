import type {
  Walkthrough,
  WalkthroughClaim,
} from "~/features/diagram/walkthrough";
import { lineOf, namesIn } from "./places";
import type { Answer } from "./prompts";

// What code can tell about a written walkthrough: a place that is not in the
// source, a name nobody wrote, and talk about the reading instead of the
// repository.

type Written = Answer["flow"][number];
type Section = "flow" | "parts" | "start";
type Draft = Pick<
  Walkthrough,
  "opening" | "flowTitle" | "flow" | "parts" | "start"
>;

const ABOUT_THE_READING =
  /\b(?:excerpts?|the (?:given|provided|supplied|shown) (?:files?|source|code)|(?:is|are|was|were) not shown|not visible|sampled|source index|the map (?:shows|lists)|file \d+)\b/i;
// Longer texts carry a second fact, and with it most of the mistakes: of 547
// reviewed claims those over 200 characters were wrong twice as often.
const LONGEST_TEXT = 190;
// Fewer than these and there is no explanation left.
const LEAST = { flow: 3, parts: 3 };

export interface Shown {
  /** By number, from 1: what the model was given. */
  files: ReadonlyArray<{ path: string; whole: string; shown: string }>;
  readme: string;
}

const OPENING_TITLE = "The whole system";

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const heading = (text: string) => tidy(text).replace(/[.:]$/, "");

/** A text that opens by saying its title again, without it. */
function withoutTitle(title: string, text: string): string {
  const [first, ...rest] = tidy(text).split(/(?<=\.)\s+/);
  return rest.length && heading(first!).toLowerCase() === title.toLowerCase()
    ? rest.join(" ")
    : tidy(text);
}

/** The words of every piece of code in a text that must be in the source. */
function codeWords(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].flatMap(
    ([, code]) => code!.match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu) ?? [],
  );
}

function createChecker(source: Shown) {
  const words = new Set<string>();
  for (const { path, shown } of source.files)
    for (const word of `${path}\n${shown}`.match(
      /[\p{L}_$][\p{L}\p{N}_$]{2,}/gu,
    ) ?? [])
      words.add(word);
  for (const word of source.readme.match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu) ?? [])
    words.add(word);

  /** Why a text cannot be published, or null. */
  const problemWith = (text: string): string | null => {
    if (!tidy(text)) return "empty";
    if (ABOUT_THE_READING.test(text)) return "talks about the reading";
    const unknown = codeWords(text).find((word) => !words.has(word));
    return unknown ? `\`${unknown}\` is not in the source` : null;
  };

  /** A long text keeps its first sentence. */
  const shortened = (text: string) =>
    text.length <= LONGEST_TEXT
      ? text
      : text.split(/(?<=[.!?])\s+(?=[A-Z`"])/)[0]!;

  const claimOf = (written: Written): WalkthroughClaim | string => {
    const text = shortened(withoutTitle(heading(written.title), written.text));
    const problem = problemWith(text) ?? problemWith(written.title);
    if (problem) return problem;
    if (text.length > LONGEST_TEXT) return "too long to be one fact";
    const seen = new Set<string>();
    const places = written.at.flatMap(({ file, name }) => {
      const cited = source.files[file - 1];
      // Only what was shown to the model can have told it anything.
      if (!cited || lineOf(cited.shown, name) === null) return [];
      const line = lineOf(cited.whole, name);
      const key = `${cited.path}:${line}`;
      if (line === null || seen.has(key)) return [];
      seen.add(key);
      return [
        { path: cited.path, name: namesIn(name).slice(-2).join("."), line },
      ];
    });
    if (!places.length) return "cites nothing that is in the source";
    const title = heading(written.title);
    return {
      title,
      text,
      at: places.slice(0, 2),
    };
  };

  return claimOf;
}

/** The answer without what cannot be so, and what was left out and why. */
export function checkAnswer(
  answer: Answer,
  source: Shown,
): { draft: Draft; opening: WalkthroughClaim[]; dropped: string[] } {
  const claimOf = createChecker(source);
  const dropped: string[] = [];
  const claims = (section: Section) =>
    answer[section].flatMap((written) => {
      const claim = claimOf(written);
      if (typeof claim !== "string") return [claim];
      dropped.push(`${section} "${written.title}": ${claim}`);
      return [];
    });
  const opening = answer.opening.flatMap(({ text, at }) => {
    const claim = claimOf({ title: OPENING_TITLE, text, at });
    if (typeof claim !== "string") return [claim];
    dropped.push(`opening: ${claim}`);
    return [];
  });
  return {
    opening,
    draft: {
      opening: opening.map(({ text }) => text).join(" "),
      flowTitle: heading(answer.flowTitle),
      flow: claims("flow"),
      parts: claims("parts"),
      start: claims("start"),
    },
    dropped,
  };
}

// "a_measure" and "measure", "readAsync" and "readSync": one path runs one.
const twinless = (name: string) =>
  (namesIn(name).at(-1) ?? "")
    .replace(/^a_|^async_?|_?a?sync$/i, "")
    .toLowerCase();

/**
 * A path without the steps that leave it for the other version of a function
 * it already went through, and parts that do not say a step again.
 */
export function withoutStrays<Claims extends Pick<Draft, "flow" | "parts">>(
  claims: Claims,
): Claims {
  const through = new Map<string, string>();
  const flow = claims.flow.filter(({ at }) =>
    at.every(({ path, name }) => {
      const key = `${path}:${twinless(name)}`;
      const known = through.get(key) ?? name;
      through.set(key, known);
      return known === name;
    }),
  );
  const told = new Set(flow.map(({ text }) => text));
  return {
    ...claims,
    flow,
    parts: claims.parts.filter(({ text }) => !told.has(text)),
  };
}

/** Why what is left explains too little, or null. */
export function tooLittle(draft: Draft): string | null {
  if (!draft.flowTitle) return "no title for the flow";
  for (const section of ["flow", "parts"] as const)
    if (draft[section].length < LEAST[section])
      return `only ${draft[section].length} ${section}`;
  return null;
}
