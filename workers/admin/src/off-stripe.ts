// Money GitDiagram was paid outside Stripe's card charges (a bank transfer
// against an invoice marked paid out of band, or none at all). The Usage tab
// counts these with Stripe's as sponsor money. Add a line when one lands:
// the day it reached the bank (Toronto), the amount in US dollars, and who.

export interface OffStripePayment {
  /** A stable id (never reuse one). */
  id: string;
  /** When it landed in the bank, Toronto date. */
  date: string;
  usd: number;
  from: string;
  how: string;
}

export const OFF_STRIPE: OffStripePayment[] = [
  {
    id: "temporal-2026-11",
    date: "2026-11-09",
    usd: 4498,
    from: "Temporal Technologies (Dec 2026 shared spot + Jan 2027 exclusive)",
    how: "ACH via BILL; Stripe invoice NIKTVZPC-0001 marked paid out of band",
  },
];
