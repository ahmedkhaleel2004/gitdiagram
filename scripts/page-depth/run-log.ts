import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

// What the two page-depth back-fills share: their options, and a log that is
// both the record of a run and where the next one goes on.

export interface LogLine {
  repo: string;
  /** "failed" is tried again by the next run, up to MAX_TRIES. */
  outcome: "done" | "skipped" | "failed";
  usd: number;
  ms: number;
  at: string;
  /** What it was done with: another version is not done yet. */
  version?: string;
  note?: string;
}

const MAX_TRIES = 3;

/** `--name value` as a number, or its default. Stops on anything else. */
export function numberOption(
  args: readonly string[],
  name: string,
  standard: number,
): number {
  const index = args.indexOf(name);
  if (index < 0) return standard;
  const value = Number(args[index + 1]);
  if (!args[index + 1] || !Number.isFinite(value) || value < 0)
    throw new Error(`${name} needs a number.`);
  return value;
}

export function textOption(
  args: readonly string[],
  name: string,
): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--"))
    throw new Error(`${name} needs a value.`);
  return value;
}

/** The lines of a log. A last line cut off by a crash is left out. */
export function parseLog(text: string): LogLine[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as LogLine];
    } catch {
      return [];
    }
  });
}

/** What is settled for this version, and what every run so far has cost. */
export function readProgress(lines: readonly LogLine[], version?: string) {
  const tries = new Map<string, number>();
  const settled = new Set<string>();
  let usd = 0;
  for (const line of lines) {
    usd += line.usd;
    if (line.version !== version) continue;
    if (line.outcome !== "failed") settled.add(line.repo);
    else {
      const count = (tries.get(line.repo) ?? 0) + 1;
      tries.set(line.repo, count);
      if (count >= MAX_TRIES) settled.add(line.repo);
    }
  }
  return { settled, usd };
}

export function openLog(path: string, version?: string) {
  const progress = readProgress(
    existsSync(path) ? parseLog(readFileSync(path, "utf8")) : [],
    version,
  );
  return {
    ...progress,
    write(line: Omit<LogLine, "at" | "version">) {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(
        path,
        `${JSON.stringify({ ...line, version, at: new Date().toISOString() })}\n`,
      );
    },
  };
}

interface Pace {
  concurrency: number;
  /** Rest after each one, for every worker. */
  gapMs: number;
  /** Stops before the total, earlier runs included, could pass this. */
  capUsd: number;
  spentUsd: number;
  /** What one may cost at most: held back while it runs. */
  mostUsd: number;
}

// Failures in a row that stop a run: then it is not about the repositories.
const STOP_AFTER = 6;

/**
 * Runs `work` over the queue at the given pace. `work` says what it cost and
 * whether it failed. Returns why it stopped early, or null.
 */
export async function runPaced<T>(
  queue: readonly T[],
  pace: Pace,
  work: (item: T, index: number) => Promise<{ usd: number; failed: boolean }>,
): Promise<{ spentUsd: number; stopped: string | null }> {
  let spentUsd = pace.spentUsd;
  let running = 0;
  let next = 0;
  let failures = 0;
  let stopped: string | null = null;
  const worker = async () => {
    while (next < queue.length && !stopped) {
      if (spentUsd + (running + 1) * pace.mostUsd > pace.capUsd) {
        // The last ones may cost less than was held for them.
        if (running) return;
        stopped = `the cap of $${pace.capUsd} is reached`;
        return;
      }
      const index = next++;
      running++;
      const { usd, failed } = await work(queue[index]!, index);
      running--;
      spentUsd += usd;
      failures = failed ? failures + 1 : 0;
      if (failures >= STOP_AFTER) stopped = `${STOP_AFTER} failures in a row`;
      if (pace.gapMs && next < queue.length && !stopped)
        await new Promise((resolve) => setTimeout(resolve, pace.gapMs));
    }
  };
  await Promise.all(Array.from({ length: pace.concurrency }, worker));
  return { spentUsd, stopped };
}
