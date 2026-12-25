// What videos cost and what they bring in, from the records themselves:
// every made video's own cost (its artifact's stats in R2: the writer models
// plus the voice) and Stripe's charges for paid videos. Read every ten
// minutes; an artifact's stats never change, so each is read once and kept.

import {
  readHashSnapshot,
  type HashSnapshot,
} from "../../../src/server/storage/hash-snapshot";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { S3Client } from "bun";

const DAY = 24 * 60 * 60_000;
const WINDOW_DAYS = 30;

export interface MoneyView {
  at: number;
  /** Videos made today (UTC, the same day as the site's budget). */
  today: { videos: number; voiceUsd: number };
  month: {
    days: number;
    videos: number;
    usd: number;
    modelUsd: number;
    voiceUsd: number;
  };
  /** Paid videos (Stripe), the same 30 days; null when Stripe could not be read. */
  sales: {
    paid: number;
    grossUsd: number;
    refunded: number;
    refundedUsd: number;
    today: number;
  } | null;
}

interface Secrets {
  UPSTASH_REDIS_REST_URL: string;
  UPSTASH_REDIS_REST_TOKEN: string;
  R2_ACCOUNT_ID: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  R2_PUBLIC_BUCKET: string;
  STRIPE_SECRET_KEY?: string;
}

type Cost = [model: number, voice: number];

export class Money {
  private costs = new Map<string, Cost>();
  private readonly cacheFile: string;
  private r2: S3Client;

  constructor(
    private readonly secrets: Secrets,
    stateDir: string,
  ) {
    this.cacheFile = join(stateDir, "video-costs.json");
    try {
      this.costs = new Map(
        Object.entries(
          JSON.parse(readFileSync(this.cacheFile, "utf8")) as Record<
            string,
            Cost
          >,
        ),
      );
    } catch {
      this.costs = new Map();
    }
    this.r2 = new S3Client({
      accessKeyId: secrets.R2_ACCESS_KEY_ID,
      secretAccessKey: secrets.R2_SECRET_ACCESS_KEY,
      bucket: secrets.R2_PUBLIC_BUCKET,
      endpoint: `https://${secrets.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    });
  }

  private snapshot?: HashSnapshot;

  private async redis<T>(command: unknown[]): Promise<T> {
    const response = await fetch(this.secrets.UPSTASH_REDIS_REST_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.secrets.UPSTASH_REDIS_REST_TOKEN}`,
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json()) as { result?: T; error?: string };
    if (!response.ok || body.error)
      throw new Error(body.error ?? `Redis ${response.status}`);
    return body.result as T;
  }

  /**
   * One video's cost from its artifact, read once and kept; null when the
   * artifact is gone. Any other failure is thrown: a cost left out would show
   * as money not spent.
   */
  private async cost(repo: string, createdAt: string): Promise<Cost | null> {
    const key = `${repo.toLowerCase()}@${createdAt}`;
    const known = this.costs.get(key);
    if (known) return known;
    try {
      const artifact = (await this.r2
        .file(`video/v1/${repo.toLowerCase()}/artifact.json`)
        .json()) as {
        createdAt?: string;
        stats?: {
          plannerCostUsd?: number | null;
          voiceCostUsd?: number | null;
        };
      };
      // Regenerated since the index was read: that one is counted next time.
      if (artifact.createdAt !== createdAt) return null;
      const cost: Cost = [
        artifact.stats?.plannerCostUsd ?? 0,
        artifact.stats?.voiceCostUsd ?? 0,
      ];
      this.costs.set(key, cost);
      return cost;
    } catch (error) {
      if ((error as { code?: string }).code === "NoSuchKey") return null;
      throw new Error(`Could not read what ${repo}'s video cost: ${error}`, {
        cause: error,
      });
    }
  }

  async read(now = Date.now()): Promise<MoneyView> {
    this.snapshot = await readHashSnapshot(
      this.redis.bind(this),
      "video:v1:index",
      this.snapshot,
    );
    const since = now - WINDOW_DAYS * DAY;
    const midnight = utcMidnight(now);
    const made: Array<{ repo: string; createdAt: string; at: number }> = [];
    for (const [repo, value] of Object.entries(this.snapshot.rows)) {
      try {
        const entry = JSON.parse(value) as { createdAt?: string };
        const at = Date.parse(entry.createdAt ?? "");
        if (at >= since) made.push({ repo, createdAt: entry.createdAt!, at });
      } catch {
        // A malformed index entry: not counted.
      }
    }
    const costs: Array<{ at: number; cost: Cost }> = [];
    for (let i = 0; i < made.length; i += 16) {
      const batch = made.slice(i, i + 16);
      const read = await Promise.all(
        batch.map((m) => this.cost(m.repo, m.createdAt)),
      );
      read.forEach((cost, j) => {
        if (cost) costs.push({ at: batch[j]!.at, cost });
      });
    }
    this.persist(since);
    const sum = (list: typeof costs, which: 0 | 1 | null) =>
      list.reduce(
        (total, { cost }) =>
          total + (which === null ? cost[0] + cost[1] : cost[which]),
        0,
      );
    const today = costs.filter((c) => c.at >= midnight);
    return {
      at: now,
      today: { videos: today.length, voiceUsd: sum(today, 1) },
      month: {
        days: WINDOW_DAYS,
        videos: costs.length,
        usd: sum(costs, null),
        modelUsd: sum(costs, 0),
        voiceUsd: sum(costs, 1),
      },
      sales: await this.sales(since, midnight).catch((error: unknown) => {
        console.error(
          JSON.stringify({ event: "stripe_failed", error: String(error) }),
        );
        return null;
      }),
    };
  }

  private async sales(
    since: number,
    midnight: number,
  ): Promise<MoneyView["sales"]> {
    const key = this.secrets.STRIPE_SECRET_KEY;
    if (!key) return null;
    let paid = 0,
      gross = 0,
      refunded = 0,
      refundedCents = 0,
      today = 0;
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams({
        limit: "100",
        "created[gte]": String(Math.floor(since / 1000)),
      });
      if (after) query.set("starting_after", after);
      const response = await fetch(
        `https://api.stripe.com/v1/charges?${query}`,
        {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(20_000),
        },
      );
      const body = (await response.json()) as {
        data?: Array<{
          id: string;
          paid: boolean;
          status: string;
          amount: number;
          amount_refunded: number;
          created: number;
          description: string | null;
        }>;
        has_more?: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !body.data)
        throw new Error(body.error?.message ?? `Stripe ${response.status}`);
      for (const charge of body.data) {
        if (!charge.paid || charge.status !== "succeeded") continue;
        if (!/video/i.test(charge.description ?? "")) continue;
        paid++;
        gross += charge.amount;
        if (charge.amount_refunded > 0) refunded++;
        refundedCents += charge.amount_refunded;
        if (charge.created * 1000 >= midnight) today++;
      }
      if (!body.has_more || !body.data.length) break;
      after = body.data[body.data.length - 1]!.id;
    }
    return {
      paid,
      grossUsd: gross / 100,
      refunded,
      refundedUsd: refundedCents / 100,
      today,
    };
  }

  /** Keeps what is still inside the window, so the file stays small. */
  private persist(since: number) {
    for (const key of this.costs.keys()) {
      const at = Date.parse(key.slice(key.lastIndexOf("@") + 1));
      if (!(at >= since)) this.costs.delete(key);
    }
    try {
      mkdirSync(join(this.cacheFile, ".."), { recursive: true });
      writeFileSync(
        this.cacheFile,
        JSON.stringify(Object.fromEntries(this.costs)),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "cost_cache_write_failed",
          error: String(error),
        }),
      );
    }
  }
}

/** The start of today's UTC day, when the site's daily video budget starts over. */
export function utcMidnight(now: number): number {
  return now - (now % DAY);
}
