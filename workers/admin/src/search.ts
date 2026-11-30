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
      /** Share of today's answers naming GitDiagram; null when none came back. */
      named: number | null;
      linked: number;
      answered: number;
      week: number | null;
      weekBefore: number | null;
      /** Oldest first, one a day. */
      trend: Array<number | null>;
    }>;
    competitors: Array<[string, number]>;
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
          const stats = latest.variants[variant];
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
      }
    : null;

  const report = panel?.latest ?? null;
  const previous = panel?.history[0];
  const weekly = report
    ? {
        week: report.week,
        done: report.finishedAt !== null,
        costUsd: report.costUsd,
        prompts: report.prompts,
        covered: report.covered,
        engines: PANEL_ENGINES.map((engine) => {
          const stats = report.engines[engine];
          const before = previous?.engines[engine];
          return {
            label: PANEL_ENGINE_LABELS[engine],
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
