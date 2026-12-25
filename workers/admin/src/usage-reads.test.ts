import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Usage } from "./usage";

const realFetch = globalThis.fetch;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gd-usage-test-"));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

/** A Usage on an empty state directory, with its private readers in reach. */
function start<T>(changed: () => void = () => {}) {
  return new Usage(
    {
      STRIPE_SECRET_KEY: "test",
      POSTHOG_PERSONAL_API_KEY: "test",
    } as ConstructorParameters<typeof Usage>[0],
    dir,
    () => null,
    changed,
  ) as unknown as T;
}

describe("Stripe charges", () => {
  it("reads all of them until that has worked once, then the last 40 days", async () => {
    const usage = start<{
      s: { charges: Record<string, unknown> };
      readStripe(): Promise<void>;
    }>();
    // Two pages, the second one failing at first.
    let broken = true;
    const asked: Array<string | null> = [];
    globalThis.fetch = (async (input: string) => {
      const query = new URL(input).searchParams;
      asked.push(query.get("created[gte]"));
      const second = query.has("starting_after");
      if (second && broken) return new Response("{}", { status: 500 });
      return Response.json({
        data: [
          {
            id: second ? "old" : "new",
            paid: true,
            status: "succeeded",
            amount: 500,
            amount_refunded: 0,
            created: second ? 1_750_000_000 : 1_790_000_000,
            currency: "usd",
            description: "Video",
          },
        ],
        has_more: !second,
      });
    }) as unknown as typeof fetch;

    await expect(usage.readStripe()).rejects.toThrow("500");
    broken = false;
    await usage.readStripe();
    expect(asked).toEqual([null, null, null, null]);
    expect(usage.s.charges).toMatchObject({
      old: [1_750_000_000, 500, 0],
      new: [1_790_000_000, 500, 0],
    });

    asked.length = 0;
    await usage.readStripe();
    expect(Number(asked[0])).toBeGreaterThan(Date.now() / 1000 - 41 * 86_400);
  });
});
