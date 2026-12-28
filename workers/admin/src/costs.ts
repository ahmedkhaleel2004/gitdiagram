// What drawing diagrams costs, day by day (UTC), and what is left of the
// credits that pay for it.
//
// - OpenAI: its own bill and request counts for GPT-6 Luna in the site's
//   project. The bill already leaves out the free daily tokens. Tests run on
//   the site's key are in there too.
// - Sarvam has no billing API. Each run logs its cost, the logs keep 5% of
//   requests, and Cloudflare scales the sums back up, so a day is an estimate.
//   Logs last about a week: every finished day is saved here.
// - Sarvam's balance: the one last read on its billing page, less what the
//   site and the walkthrough back-fill have spent since.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { redis, type RedisSecrets } from "./redis";
import { saveStateFile, tryStateFile } from "./state-file";

const DAY = 24 * 60 * 60_000;
const HISTORY_DAYS = 45;
const SHOWN_DAYS = 30;
/** The logs still have these whole days. */
const LOG_DAYS = 5;
const CLOUDFLARE_MS = 6 * 60 * 60_000;
/** Diagrams went to OpenAI's free tokens and Sarvam during this day. */
export const SWITCHED_ON = "2026-12-22";
/** The days before the switch that the page compares with: all billed ones. */
const BEFORE_DAYS = 5;
/** As in src/server/generate/pricing.ts: Sarvam bills in rupees. */
const INR_PER_USD = 92.6;
/** As in src/server/generate/complimentary-gate.ts. */
const FREE_TOKENS_A_DAY = 10_000_000;
const QUOTA_BUCKET = "openai-complimentary-small-models";
const LUNA = /^gpt-6-luna/;
const CLOUDFLARE_ACCOUNT = "8a4f309f2639721dc9f4f0d1790fd6d5";

export interface CostDay {
  date: string;
  /** What OpenAI billed for Luna, after its free tokens. */
  openaiUsd: number;
  /** Luna requests, one a diagram but for a few repairs. */
  luna: number;
  lunaTokens: number;
  /** Null when the logs were gone before this day was read. */
  sarvam: { diagrams: number; usd: number } | null;
}

interface SarvamBalance {
  rupees: number;
  at: number;
  /** What that UTC day had already cost when the balance was read. */
  dayUsdThen: number;
}

export interface CostsView {
  at: number;
  switchedOn: string;
  days: Array<
    CostDay & {
      /** Luna's diagrams, split by how much of the day's tokens were free. */
      free: number;
      billed: number;
    }
  >;
  /** OpenAI's bill for Luna a day, before the switch. */
  beforeUsd: number | null;
  freeTokens: { used: number; limit: number } | null;
  openai: { leftUsd: number; at: number } | null;
  sarvam: {
    leftInr: number;
    leftUsd: number;
    setInr: number;
    setAt: number;
    /** Days left at the pace of the last whole days, or null. */
    days: number | null;
  } | null;
  cloudflare: { monthUsd: number; at: number } | null;
  /** What could not be read just now. */
  unread: string[];
}

interface Saved {
  days: Record<string, CostDay>;
  balance: SarvamBalance | null;
  cloudflare: CostsView["cloudflare"];
  /** The last answer, for the first page after a restart. */
  view: CostsView | null;
}

export const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** How many of a day's Luna diagrams the free tokens paid for. */
export function splitLuna(day: CostDay): { free: number; billed: number } {
  // Under a cent is OpenAI's rounding, not a bill.
  const share =
    day.openaiUsd < 0.01 || !day.lunaTokens
      ? 1
      : Math.min(1, FREE_TOKENS_A_DAY / day.lunaTokens);
  const free = Math.round(day.luna * share);
  return { free, billed: day.luna - free };
}

/** Sarvam's credit now, from the balance last read and what was spent since. */
export function sarvamLeft(
  balance: SarvamBalance,
  days: Record<string, CostDay>,
  backfillUsd: number,
): number {
  const from = dateOf(balance.at);
  const site = Object.values(days)
    .filter((day) => day.date >= from)
    .reduce((total, day) => total + (day.sarvam?.usd ?? 0), 0);
  return (
    balance.rupees - (site - balance.dayUsdThen + backfillUsd) * INR_PER_USD
  );
}

export class Costs {
  private readonly file: string;
  private saved: Saved = {
    days: {},
    balance: null,
    cloudflare: null,
    view: null,
  };

  constructor(
    private readonly secrets: RedisSecrets,
    stateDir: string,
    private readonly config = join(homedir(), ".config/gitdiagram"),
    private readonly home = homedir(),
  ) {
    this.file = join(stateDir, "diagram-costs.json");
    if (existsSync(this.file))
      this.saved = {
        ...this.saved,
        ...(JSON.parse(readFileSync(this.file, "utf8")) as Partial<Saved>),
      };
  }

  get latest(): CostsView | null {
    return this.saved.view;
  }

  private key(name: string) {
    return readFileSync(join(this.config, name), "utf8").trim();
  }

  async read(now = Date.now()): Promise<CostsView> {
    const unread: string[] = [];
    const attempt = async <T>(what: string, run: () => Promise<T> | T) => {
      try {
        return await run();
      } catch (error) {
        unread.push(what);
        console.error(
          JSON.stringify({ event: "costs_failed", what, error: String(error) }),
        );
        return null;
      }
    };
    const [, , freeTokens, openai] = await Promise.all([
      attempt("OpenAI's bill", () => this.readOpenAi(now)),
      attempt("Sarvam's runs", () => this.readSarvam(now)),
      attempt("the free tokens", () => this.readFreeTokens(now)),
      attempt("OpenAI's balance", () => this.readOpenAiBalance()),
      attempt("Cloudflare's use", () => this.readCloudflare(now)),
    ]);
    const oldest = dateOf(now - HISTORY_DAYS * DAY);
    for (const date of Object.keys(this.saved.days))
      if (date < oldest) delete this.saved.days[date];
    const sarvam = await attempt("the back-fill's log", () =>
      this.sarvamView(now),
    );
    const view = this.view(now, { freeTokens, openai, sarvam, unread });
    this.saved.view = view;
    tryStateFile(
      this.file,
      JSON.stringify(this.saved),
      "diagram_costs_write_failed",
    );
    return view;
  }

  private view(
    now: number,
    read: Pick<CostsView, "freeTokens" | "openai" | "sarvam" | "unread">,
  ): CostsView {
    const days = Object.values(this.saved.days).sort((a, b) =>
      a.date < b.date ? -1 : 1,
    );
    const before = days
      .filter((day) => day.date < SWITCHED_ON)
      .slice(-BEFORE_DAYS);
    return {
      at: now,
      switchedOn: SWITCHED_ON,
      days: days
        .slice(-SHOWN_DAYS)
        .map((day) => ({ ...day, ...splitLuna(day) })),
      beforeUsd: before.length
        ? before.reduce((total, day) => total + day.openaiUsd, 0) /
          before.length
        : null,
      cloudflare: this.saved.cloudflare,
      ...read,
    };
  }

  private day(date: string): CostDay {
    return (this.saved.days[date] ??= {
      date,
      openaiUsd: 0,
      luna: 0,
      lunaTokens: 0,
      sarvam: null,
    });
  }

  private async openAi<T>(path: string, from: number): Promise<T[]> {
    const rows: T[] = [];
    let page = "";
    do {
      const response = await fetch(
        `https://api.openai.com/v1/organization/${path}&start_time=${from / 1000}${page}`,
        {
          headers: { Authorization: `Bearer ${this.key("openai-admin-key")}` },
          signal: AbortSignal.timeout(90_000),
        },
      );
      if (!response.ok) throw new Error(`OpenAI answered ${response.status}`);
      const body = (await response.json()) as {
        data: T[];
        has_more?: boolean;
        next_page?: string;
      };
      rows.push(...body.data);
      page = body.has_more ? `&page=${body.next_page}` : "";
    } while (page);
    return rows;
  }

  /** The bill settles for a day or two, so the last three days are read again. */
  private async readOpenAi(now: number) {
    const today = now - (now % DAY);
    const known = Object.values(this.saved.days).some((day) => day.luna);
    const from = today - (known ? 3 : HISTORY_DAYS - 1) * DAY;
    interface Bucket<R> {
      start_time: number;
      results: R[];
    }
    const [bill, use] = await Promise.all([
      this.openAi<
        Bucket<{ line_item: string | null; amount: { value: number | string } }>
      >("costs?limit=60&group_by=line_item", from),
      this.openAi<
        Bucket<{
          model: string | null;
          input_tokens: number;
          output_tokens: number;
          num_model_requests: number;
        }>
      >("usage/completions?bucket_width=1d&limit=31&group_by=model", from),
    ]);
    for (const bucket of bill)
      this.day(dateOf(bucket.start_time * 1000)).openaiUsd = bucket.results
        .filter((row) => LUNA.test(row.line_item ?? ""))
        .reduce((total, row) => total + Number(row.amount.value), 0);
    for (const bucket of use) {
      const rows = bucket.results.filter((row) => LUNA.test(row.model ?? ""));
      const day = this.day(dateOf(bucket.start_time * 1000));
      day.luna = rows.reduce((n, row) => n + row.num_model_requests, 0);
      day.lunaTokens = rows.reduce(
        (n, row) => n + row.input_tokens + row.output_tokens,
        0,
      );
    }
  }

  private async sarvamRuns(from: number, to: number) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT}/workers/observability/telemetry/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.key("cloudflare-api-token")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          queryId: "diagram-costs",
          timeframe: { from, to },
          view: "calculations",
          parameters: {
            datasets: ["cloudflare-workers"],
            filters: [
              {
                key: "event",
                operation: "eq",
                type: "string",
                value: "generate.stream.finished",
              },
              {
                key: "provider",
                operation: "eq",
                type: "string",
                value: "sarvam",
              },
              // A run that stopped before a model was asked has no cost.
              { key: "cost_usd", operation: "exists", type: "number" },
            ],
            calculations: [
              { operator: "count", alias: "diagrams" },
              {
                operator: "sum",
                key: "cost_usd",
                keyType: "number",
                alias: "usd",
              },
            ],
          },
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      result?: {
        calculations?: Array<{
          alias?: string;
          aggregates: Array<{ value: number }>;
        }>;
      };
    } | null;
    const found = body?.result?.calculations;
    if (!response.ok || !body?.success || !found)
      throw new Error(`Cloudflare's logs answered ${response.status}`);
    const total = (alias: string) =>
      found
        .find((entry) => entry.alias === alias)
        ?.aggregates.reduce((sum, row) => sum + row.value, 0) ?? 0;
    return { diagrams: Math.round(total("diagrams")), usd: total("usd") };
  }

  /** Today and yesterday, and any day the logs still have that is missing. */
  private async readSarvam(now: number) {
    const today = now - (now % DAY);
    for (let back = LOG_DAYS; back >= 0; back--) {
      const from = today - back * DAY;
      const date = dateOf(from);
      if (back > 1 && this.saved.days[date]?.sarvam) continue;
      this.day(date).sarvam = await this.sarvamRuns(
        from,
        Math.min(now, from + DAY - 1),
      );
    }
  }

  private async readFreeTokens(now: number) {
    const used = await redis<string | null>(this.secrets, [
      "HGET",
      `quota:v2:${dateOf(now)}:${QUOTA_BUCKET}`,
      "used_tokens",
    ]);
    return { used: Number(used) || 0, limit: FREE_TOKENS_A_DAY };
  }

  /** The balance watch on this server works it out every 15 minutes. */
  private readOpenAiBalance() {
    const lines = readFileSync(
      join(this.home, ".local/share/gitdiagram-openai-balance/watch.log"),
      "utf8",
    )
      .trim()
      .split("\n");
    for (const line of lines.reverse()) {
      if (!line.startsWith("{")) continue;
      const { at, leftUsd } = JSON.parse(line) as {
        at: string;
        leftUsd: number;
      };
      return { leftUsd, at: Date.parse(at) };
    }
    throw new Error("The balance watch has no reading");
  }

  private backfillUsd(since: number): number {
    const file = join(this.home, ".local/state/gitdiagram/walkthroughs.jsonl");
    if (!existsSync(file)) return 0;
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { at: string; usd?: number })
      .filter((run) => Date.parse(run.at) > since)
      .reduce((total, run) => total + (run.usd ?? 0), 0);
  }

  private sarvamView(now: number): CostsView["sarvam"] {
    const balance = this.saved.balance;
    if (!balance) return null;
    const leftInr = sarvamLeft(
      balance,
      this.saved.days,
      this.backfillUsd(balance.at),
    );
    // The last three whole days since the switch.
    const recent = Object.values(this.saved.days)
      .filter(
        (day) => day.sarvam && day.date > SWITCHED_ON && day.date < dateOf(now),
      )
      .sort((a, b) => (a.date < b.date ? 1 : -1))
      .slice(0, 3);
    const perDay =
      recent.reduce((total, day) => total + day.sarvam!.usd, 0) /
      (recent.length || 1);
    const leftUsd = leftInr / INR_PER_USD;
    return {
      leftInr,
      leftUsd,
      setInr: balance.rupees,
      setAt: balance.at,
      days: perDay > 0 ? Math.max(0, Math.round(leftUsd / perDay)) : null,
    };
  }

  /** Saves the balance Sarvam's billing page showed at `at`. */
  async setSarvamBalance(rupees: number, at = Date.now()) {
    const { usd } = await this.sarvamRuns(at - (at % DAY), at);
    this.saved.balance = { rupees, at, dayUsdThen: usd };
    saveStateFile(this.file, JSON.stringify(this.saved));
  }

  /** What a month costs at the last day's traffic, from the repo's own script. */
  private async readCloudflare(now: number) {
    if (now - (this.saved.cloudflare?.at ?? 0) < CLOUDFLARE_MS) return;
    const script = join(import.meta.dir, "../../../scripts/cf-usage.mjs");
    const run = Bun.spawn([process.execPath, script, "--site", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    });
    const [out, problem, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    if (code !== 0) throw new Error(problem.slice(0, 300) || `exit ${code}`);
    const { projectedMonth, problems } = JSON.parse(out) as {
      projectedMonth: { cost: { total: number } };
      problems: string[];
    };
    // A part it could not read would make the month look cheaper.
    if (problems.length) throw new Error(problems.join("; "));
    this.saved.cloudflare = { monthUsd: projectedMonth.cost.total, at: now };
  }
}
