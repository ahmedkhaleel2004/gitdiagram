/**
 * Opus 5.6 as the director: each repository is read once, then every setup
 * writes its script through production's createFilmWriters, Haiku 5.5 designs
 * the first run's films, and two judges rank the scripts blind.
 *
 *   . experiments/video-haiku-designer/env.sh
 *   bun --conditions=react-server experiments/video-opus-5-6/run.ts
 */
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeCostUsd, claudePrice } from "~/server/anthropic-pricing";
import { createFilmWriters, designGroups } from "~/server/explainer/director";
import { readRepositoryForVideo } from "~/server/explainer/repository";
import { scriptWordCount, type Script } from "~/server/explainer/script";
import { normalizeShots } from "~/server/explainer/shots";

const OUT = join(process.cwd(), "experiments/video-opus-5-6/out");
const REPOS = [
  "fastapi/fastapi",
  "BurntSushi/ripgrep",
  "pmndrs/zustand",
  "excalidraw/excalidraw",
  "ainoya/cloudflare-dom-distiller",
  "s-t-e-f-a-n/BillCollector",
];
const HAIKU = { model: "claude-haiku-5-5", effort: "medium" } as const;
const SETUPS = {
  "5.5-low": { model: "claude-opus-5-5", effort: "low" },
  "5.6-low": { model: "claude-opus-5-6", effort: "low" },
  "5.6-medium": { model: "claude-opus-5-6", effort: "medium" },
} as const;
type Setup = keyof typeof SETUPS;
const NAMES = Object.keys(SETUPS) as Setup[];
const RUNS = [1, 2];

const RUBRIC = `You judge narration scripts for a ninety-second film that explains one GitHub repository to a newcomer deciding whether it is useful to them. The scripts are labelled by letter only. You also get the repository material they were written from.
The brief they were given: 195 to 220 words in 20 to 26 beats and 8 to 10 scenes; one flowing story told by a senior engineer, opening on a moment or a problem, uses first in plain words, then how it works, then one design decision, then an ending that returns to the opening; complete spoken sentences, no feature list, no slogans; nothing the material does not support; each beat's brief names concrete real things to show.
Score each 1-10 on: story (hook, one thread, ending), voice (natural spoken English), truth (every claim supported by the material; name anything that is not), clarity (a newcomer can follow), briefs (concrete, real, varied), overall. Then rank best to worst, no ties. Be critical.
Reply with only JSON: {"scripts": {"<letter>": {"story": n, "voice": n, "truth": n, "clarity": n, "briefs": n, "overall": n, "unsupported": ["claim"], "note": "one sentence"}}, "ranking": ["<letter>"]}`;
const parse = (text: string) =>
  JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));

interface Row {
  repo: string;
  setup: Setup;
  run: number;
  ms: number;
  costUsd: number | null;
  calls: number;
  outputTokens: number;
  words: number;
  beats: number;
  scenes: number;
  script: Script;
  designMs?: number;
  undesigned?: number;
  warnings?: string[];
  error?: string;
}
const rows: Row[] = [];
const verdicts: unknown[] = [];
let judgeUsd = 0;
await mkdir(OUT, { recursive: true });
const save = () =>
  writeFile(
    join(OUT, "results.json"),
    JSON.stringify({ rows, verdicts, judgeUsd }, null, 2),
  );

async function film(
  repository: Awaited<ReturnType<typeof readRepositoryForVideo>>,
  repo: string,
  setup: Setup,
  run: number,
) {
  const writers = createFilmWriters(
    repository.prompt,
    { ...SETUPS[setup], designer: HAIKU },
    { images: repository.pictures },
  );
  const started = Date.now();
  try {
    const script = await writers.direct(AbortSignal.timeout(240_000));
    const row: Row = {
      repo,
      setup,
      run,
      ms: Date.now() - started,
      costUsd: writers.usage.costUsd,
      // Without the designer's prewarm.
      calls: writers.usage.calls - 1,
      outputTokens: writers.usage.outputTokens,
      words: scriptWordCount(script),
      beats: script.beats.length,
      scenes: designGroups(script).length,
      script,
    };
    rows.push(row);
    if (run === 1) {
      const designing = Date.now();
      const shots = await writers.design(script, AbortSignal.timeout(240_000));
      row.designMs = Date.now() - designing;
      row.undesigned = script.beats.length - shots.size;
      row.warnings = normalizeShots(script, shots, repository.facts).warnings;
    }
    const { script: _, ...shown } = row;
    console.info(JSON.stringify(shown));
  } catch (error) {
    console.error("FAILED", repo, setup, run, error);
    verdicts.push({ failed: { repo, setup, run, error: String(error) } });
  }
  await save();
}

async function judge(repo: string, run: number, material: string) {
  const entries = rows.filter((r) => r.repo === repo && r.run === run);
  if (entries.length < 2) return;
  const shuffled = entries
    .map((entry) => ({ entry, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ entry }) => entry);
  const key = Object.fromEntries(shuffled.map((e, i) => ["ABC"[i]!, e.setup]));
  const text = `${material}\n\n${shuffled
    .map(
      (e, i) =>
        `## Script ${"ABC"[i]}\n${e.script.beats
          .map(
            (b, n) =>
              `${n + 1}. [${b.scene}] "${b.narration}" (brief: ${b.brief})`,
          )
          .join("\n")}\nOutro: ${e.script.outro}`,
    )
    .join("\n\n")}`;
  const claude = async () => {
    const m = await new Anthropic().messages
      .stream({
        model: "claude-opus-5-5",
        max_tokens: 16_000,
        system: RUBRIC,
        messages: [{ role: "user", content: text }],
      })
      .finalMessage();
    judgeUsd += claudeCostUsd(claudePrice("claude-opus-5-5")!, {
      input: m.usage.input_tokens,
      output: m.usage.output_tokens,
    });
    const b = m.content.find((x) => x.type === "text");
    return parse(b?.type === "text" ? b.text : "");
  };
  const gpt = async () => {
    const r = await new OpenAI().responses.create({
      model: "gpt-6.2-sol",
      store: false,
      instructions: RUBRIC,
      reasoning: { effort: "medium" },
      input: text,
    });
    return parse(r.output_text);
  };
  const [c, g] = await Promise.all(
    [claude, gpt].map((ask) =>
      ask().catch((e: unknown) => (console.error("judge", repo, e), null)),
    ),
  );
  verdicts.push({ repo, run, key, claude: c, gpt: g });
  await save();
}

// Two repositories at a time.
const queue = [...REPOS];
await Promise.all(
  [0, 1].map(async () => {
    for (let repo = queue.shift(); repo; repo = queue.shift()) {
      const [username, name] = repo.split("/") as [string, string];
      const repository = await readRepositoryForVideo({ username, repo: name });
      const p = repository.prompt;
      const material = `# ${repo}\n${p.description}\n\n## README\n${p.readme}\n\n## File tree\n${p.fileTree}\n\n## Source excerpts\n${p.sourceText}`;
      for (const run of RUNS) {
        await Promise.all(NAMES.map((s) => film(repository, repo, s, run)));
        await judge(repo, run, material);
      }
    }
  }),
);

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
for (const s of NAMES) {
  const mine = rows.filter((r) => r.setup === s);
  const ranks = { claude: [] as number[], gpt: [] as number[] };
  const overall = { claude: [] as number[], gpt: [] as number[] };
  const truth: number[] = [];
  for (const v of verdicts as any[]) {
    if (!v.key) continue;
    const letter = Object.keys(v.key).find((l) => v.key[l] === s);
    for (const j of ["claude", "gpt"] as const)
      if (letter && v[j]) {
        ranks[j].push(v[j].ranking.indexOf(letter) + 1);
        overall[j].push(v[j].scripts[letter].overall);
        truth.push(v[j].scripts[letter].truth);
      }
  }
  console.info(
    s,
    JSON.stringify({
      films: mine.length,
      s: +(mean(mine.map((r) => r.ms)) / 1000).toFixed(1),
      maxS: Math.round(Math.max(...mine.map((r) => r.ms)) / 1000),
      usd: +mean(mine.map((r) => r.costUsd ?? NaN)).toFixed(4),
      calls: mean(mine.map((r) => r.calls)),
      words: mine.map((r) => r.words),
      beats: mine.map((r) => r.beats),
      warnings: mine
        .map((r) => r.warnings?.length)
        .filter((n) => n !== undefined),
      undesigned: mine.map((r) => r.undesigned).filter((n) => n !== undefined),
      rank: { claude: mean(ranks.claude), gpt: mean(ranks.gpt) },
      overall: { claude: mean(overall.claude), gpt: mean(overall.gpt) },
      truth: +mean(truth).toFixed(2),
    }),
  );
}
console.info(`Claude judge $${judgeUsd.toFixed(2)}`);
