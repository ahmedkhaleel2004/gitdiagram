// The "Search" tab: whether AI assistants name GitDiagram, which questions
// they miss it on, and which crawlers read the site. The site's reports run
// to a megabyte; this keeps the few numbers worth a glance.

import {
  PANEL_ENGINE_LABELS,
  PANEL_ENGINES,
  type GapDiagnosis,
  type PanelEngine,
  type PanelView,
} from "../../../src/features/admin/ai-panel";
import {
  AI_AGENT_FAMILIES,
  AI_VARIANT_LABELS,
  AI_VARIANTS,
  type VisibilityReport,
} from "../../../src/features/admin/visibility";

const share = (part: number, whole: number) =>
  whole > 0 ? part / whole : null;

export interface SearchView {
  daily: {
    date: string;
    costUsd: number;
    variants: Array<{
      label: string;
      /** Share of the last run's answers naming GitDiagram; null when none came back. */
      named: number | null;
      linked: number;
      answered: number;
      week: number | null;
      weekBefore: number | null;
      /** Oldest first, one a day. */
      trend: Array<number | null>;
    }>;
    competitors: Array<[string, number]>;
    /** Each daily question, the ones naming GitDiagram most first. */
    questions: Question[];
  } | null;
  weekly: {
    week: string;
    done: boolean;
    costUsd: number;
    prompts: number;
    covered: number;
    engines: Array<{
      label: string;
      model: string | null;
      named: number | null;
      answered: number;
      asked: number;
      /** The week these numbers are from: ChatGPT is asked once a month. */
      week: string | null;
      /** The same share in the run before. */
      lastWeek: number | null;
    }>;
    gaps: Array<[GapDiagnosis, number]>;
    /**
     * The gaps with the same advice together, the biggest first: one fix
     * (often one page) answers every question in its group.
     */
    groups: Array<{
      diagnosis: GapDiagnosis;
      fix: string;
      questions: Array<{ text: string; missedBy: string[] }>;
    }>;
  } | null;
  crawlers: {
    days: number;
    todayAi: number;
    todaySearch: number;
    ai: Array<[string, number]>;
    search: Array<[string, number]>;
  } | null;
}

export interface Question {
  id: string;
  text: string;
  /** Days in `days` that any assistant named GitDiagram on, summed. */
  hits: number;
  /** In AI_VARIANTS order. */
  variants: Array<{
    label: string;
    /**
     * The last 7 runs, oldest first, one character each: "2" linked, "1"
     * named, "0" not named, "-" no answer.
     */
    days: string;
    named: number;
    /** The newest run's answer: its place among the tools and the line naming GitDiagram. */
    latest: { place: number | null; quote: string | null } | null;
  }>;
}

const average = (values: Array<number | null>) => {
  const known = values.filter((v): v is number => v !== null);
  return known.length
    ? known.reduce((sum, v) => sum + v, 0) / known.length
    : null;
};

export function searchView(
  visibility: VisibilityReport | null,
  panel: PanelView | null,
): SearchView {
  const summaries = visibility?.summaries ?? [];
  const latest = summaries[0];
  const daily = latest
    ? {
        date: latest.date,
        costUsd: latest.costUsd,
        variants: AI_VARIANTS.map((variant) => {
          const series = summaries.map((s) => {
            const stats = s.variants[variant];
            return stats ? share(stats.mentioned, stats.answered) : null;
          });
          // The last run that asked it: ChatGPT with search is asked twice
          // a week, the rest daily.
          const stats =
            summaries.find((s) => s.variants[variant]?.asked)?.variants[
              variant
            ] ?? latest.variants[variant];
          return {
            label: AI_VARIANT_LABELS[variant],
            named: stats ? share(stats.mentioned, stats.answered) : null,
            linked: stats?.cited ?? 0,
            answered: stats?.answered ?? 0,
            week: average(series.slice(0, 7)),
            weekBefore: average(series.slice(7, 14)),
            trend: series.slice(0, 30).reverse(),
          };
        }),
        competitors: latest.competitors.slice(0, 6),
        questions: questionsView(summaries.slice(0, 7), visibility?.latest),
      }
    : null;

  const report = panel?.latest ?? null;
  const history = panel?.history ?? [];
  const weekly = report
    ? {
        week: report.week,
        done: report.finishedAt !== null,
        costUsd: report.costUsd,
        prompts: report.prompts,
        covered: report.covered,
        engines: PANEL_ENGINES.map((engine) => {
          // The last week that asked it, and the one before: ChatGPT is
          // asked once a month.
          const weeks = [report, ...history].filter(
            (week) => week.engines[engine]?.asked,
          );
          const stats = weeks[0]?.engines[engine];
          const before = weeks[1]?.engines[engine];
          return {
            label: PANEL_ENGINE_LABELS[engine],
            week: weeks[0]?.week ?? null,
            model: report.models[engine] ?? null,
            named: stats ? share(stats.mentioned, stats.answered) : null,
            answered: stats?.answered ?? 0,
            asked: stats?.asked ?? 0,
            lastWeek: before ? share(before.mentioned, before.answered) : null,
          };
        }),
        gaps: countGaps(report.gaps.map((gap) => gap.diagnosis)),
        groups: groupGaps(report.gaps),
      }
    : null;

  const days = visibility?.agents ?? null;
  let crawlers: SearchView["crawlers"] = null;
  if (days?.length) {
    const totals = new Map<string, number>();
    for (const day of days)
      for (const [family, count] of Object.entries(day.families))
        totals.set(family, (totals.get(family) ?? 0) + count);
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    crawlers = {
      days: days.length,
      todayAi: Object.entries(days[0]!.families)
        .filter(([family]) => AI_AGENT_FAMILIES.has(family))
        .reduce((sum, [, n]) => sum + n, 0),
      todaySearch: Object.entries(days[0]!.families)
        .filter(([family]) => !AI_AGENT_FAMILIES.has(family))
        .reduce((sum, [, n]) => sum + n, 0),
      ai: sorted
        .filter(([family]) => AI_AGENT_FAMILIES.has(family))
        .slice(0, 6),
      search: sorted
        .filter(([family]) => !AI_AGENT_FAMILIES.has(family))
        .slice(0, 6),
    };
  }
  return { daily, weekly, crawlers };
}

/**
 * `view` with the previous view's panels in place of those the site could not
 * read just now: a failed read must not look like nothing ever ran.
 */
export function keepUnread(
  view: SearchView,
  previous: SearchView | undefined,
  visibility: VisibilityReport | null,
  panel: PanelView | null,
): { view: SearchView; complete: boolean } {
  const daily = Boolean(visibility?.summaries);
  const crawlers = Boolean(visibility?.agents);
  const weekly = panel !== null;
  return {
    view: {
      daily: daily || !previous ? view.daily : previous.daily,
      crawlers: crawlers || !previous ? view.crawlers : previous.crawlers,
      weekly: weekly || !previous ? view.weekly : previous.weekly,
    },
    complete: daily && crawlers && weekly,
  };
}

function countGaps(diagnoses: GapDiagnosis[]): Array<[GapDiagnosis, number]> {
  const counts = new Map<GapDiagnosis, number>();
  for (const diagnosis of diagnoses)
    counts.set(diagnosis, (counts.get(diagnosis) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

interface GapGroup {
  diagnosis: GapDiagnosis;
  fix: string;
  page: string | null;
  /** Each question, with the assistants that left GitDiagram out. */
  questions: Array<{ text: string; missedBy: string[] }>;
}

function groupGaps(
  gaps: Array<{
    diagnosis: GapDiagnosis;
    fix: string;
    page: string | null;
    text: string;
    missedBy: PanelEngine[];
  }>,
): GapGroup[] {
  const groups = new Map<string, GapGroup>();
  for (const gap of gaps) {
    const key = `${gap.diagnosis}\n${gap.fix}`;
    const group = groups.get(key) ?? {
      diagnosis: gap.diagnosis,
      fix: gap.fix,
      page: gap.page,
      questions: [],
    };
    group.questions.push({
      text: gap.text,
      missedBy: gap.missedBy.map((engine) => PANEL_ENGINE_LABELS[engine]),
    });
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) => b.questions.length - a.questions.length,
  );
}

const GITDIAGRAM = /\bgit[ -]?diagram(?:\.com)?\b/i;
const MAX_QUOTE = 280;

/** The first line of an answer naming GitDiagram, as plain text. */
export function quoteOf(text: string): string | null {
  const line = text.split("\n").find((l) => GITDIAGRAM.test(l));
  if (!line) return null;
  const plain = line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`_]{1,3}/g, "")
    .replace(/^\s*(?:#+|[-+>]|\d+[.)])\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= MAX_QUOTE) return plain;
  const cut = plain.slice(0, MAX_QUOTE);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MAX_QUOTE - 40))}…`;
}

function questionsView(
  /** Newest first. */
  runs: NonNullable<VisibilityReport["summaries"]>,
  detail: VisibilityReport["latest"] | undefined,
): Question[] {
  const newest = runs[0];
  if (!newest) return [];
  const answers = detail && detail.date === newest.date ? detail.answers : [];
  const oldestFirst = [...runs].reverse();
  const questions = newest.prompts.map((id) => {
    const variants = AI_VARIANTS.map((variant) => {
      const days = oldestFirst
        .map((run) => {
          const index = run.prompts.indexOf(id);
          return index >= 0 ? (run.marks[variant]?.[index] ?? "-") : "-";
        })
        .join("");
      const answer = answers.find(
        (a) => a.promptId === id && a.variant === variant && !a.error,
      );
      return {
        label: AI_VARIANT_LABELS[variant],
        days,
        named: [...days].filter((mark) => mark === "1" || mark === "2").length,
        latest: answer
          ? {
              place: answer.position,
              quote: answer.mentioned ? quoteOf(answer.text) : null,
            }
          : null,
      };
    });
    return {
      id,
      text: answers.find((a) => a.promptId === id)?.prompt ?? id,
      hits: variants.reduce((sum, v) => sum + v.named, 0),
      variants,
    };
  });
  return questions.sort((a, b) => b.hits - a.hits);
}
