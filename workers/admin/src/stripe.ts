interface StripeCharge {
  id: string;
  paid: boolean;
  status: string;
  amount: number;
  amount_refunded: number;
  created: number;
  currency: string;
  description: string | null;
}

/** Stripe's charges, newest first: since a moment (seconds), or all of them for 0. */
export async function* stripeCharges(
  key: string,
  since: number,
  maxPages: number,
): AsyncGenerator<StripeCharge> {
  let after: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({ limit: "100" });
    if (since) query.set("created[gte]", String(since));
    if (after) query.set("starting_after", after);
    const response = await fetch(`https://api.stripe.com/v1/charges?${query}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json()) as {
      data?: StripeCharge[];
      has_more?: boolean;
      error?: { message?: string };
    };
    if (!response.ok || !body.data)
      throw new Error(body.error?.message ?? `Stripe ${response.status}`);
    yield* body.data;
    if (!body.has_more || !body.data.length) return;
    after = body.data[body.data.length - 1]!.id;
  }
}
