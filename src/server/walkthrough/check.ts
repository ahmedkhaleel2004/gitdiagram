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
export type Section = "flow" | "parts" | "choices" | "start";
export const SECTIONS: readonly Section[] = [
  "flow",
  "parts",
  "choices",
  "start",
];
type Draft = Pick<
  Walkthrough,
  "opening" | "flowTitle" | "flow" | "parts" | "choices" | "start"
>;

const ABOUT_THE_READING =
  /\b(?:excerpts?|the (?:given|provided|supplied|shown) (?:files?|source|code)|(?:is|are|was|were) not shown|not visible|sampled|source index|the map (?:shows|lists)|file \d+)\b/i;
// Fewer than these and there is no explanation left.
const LEAST = { flow: 4, parts: 3 };

export interface Shown {
  /** By number, from 1: what the model was given. */
  files: ReadonlyArray<{ path: string; whole: string; shown: string }>;
  readme: string;
}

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

export function createChecker(source: Shown) {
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

  const claimOf = (written: Written): WalkthroughClaim | string => {
    const problem = problemWith(written.text) ?? problemWith(written.title);
    if (problem) return problem;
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
      text: withoutTitle(title, written.text),
      at: places.slice(0, 2),
    };
  };

  return { problemWith, claimOf };
}

/** The answer without what cannot be so, and what was left out and why. */
export function checkAnswer(
  answer: Answer,
  source: Shown,
): { draft: Draft; dropped: string[] } {
  const { claimOf, problemWith } = createChecker(source);
  const dropped: string[] = [];
  const claims = (section: Section) =>
    answer[section].flatMap((written) => {
      const claim = claimOf(written);
      if (typeof claim !== "string") return [claim];
      dropped.push(`${section} "${written.title}": ${claim}`);
      return [];
    });
  const opening = problemWith(answer.opening);
  if (opening) dropped.push(`opening: ${opening}`);
  return {
    draft: {
      opening: opening ? "" : tidy(answer.opening),
      flowTitle: heading(answer.flowTitle),
      flow: claims("flow"),
      parts: claims("parts"),
      choices: claims("choices"),
      start: claims("start"),
    },
    dropped,
  };
}

/** Why what is left explains too little, or null. */
export function tooLittle(draft: Draft): string | null {
  if (!draft.opening) return "no opening";
  if (!draft.flowTitle) return "no title for the flow";
  for (const section of ["flow", "parts"] as const)
    if (draft[section].length < LEAST[section])
      return `only ${draft[section].length} ${section}`;
  return null;
}
