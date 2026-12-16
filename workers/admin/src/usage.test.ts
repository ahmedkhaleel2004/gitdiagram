import { describe, expect, it } from "bun:test";

import {
  addDays,
  FIRST_DAY,
  monthOf,
  rangeWindow,
  torontoDate,
  torontoMidnight,
  weekOf,
} from "./usage";

const sec = (iso: string) => Date.parse(iso) / 1000;

describe("Toronto's calendar", () => {
  it("names the local date, not the UTC one", () => {
    // 03:00 UTC on Dec 3 is still Dec 2 in Toronto (UTC-5).
    expect(torontoDate(sec("2026-12-03T03:00:00Z"))).toBe("2026-12-02");
    expect(torontoDate(sec("2026-12-03T05:00:00Z"))).toBe("2026-12-03");
  });

  it("finds midnight in winter and in summer", () => {
    expect(torontoMidnight("2026-12-03")).toBe(sec("2026-12-03T05:00:00Z"));
    expect(torontoMidnight("2026-07-01")).toBe(sec("2026-07-01T04:00:00Z"));
  });

  it("handles the days the clocks change", () => {
    // Spring forward (Mar 8 2026) and fall back (Nov 1 2026) start at midnight EST/EDT.
    expect(torontoMidnight("2026-03-08")).toBe(sec("2026-03-08T05:00:00Z"));
    expect(torontoMidnight("2026-03-09")).toBe(sec("2026-03-09T04:00:00Z"));
    expect(torontoMidnight("2026-11-01")).toBe(sec("2026-11-01T04:00:00Z"));
    expect(torontoMidnight("2026-11-02")).toBe(sec("2026-11-02T05:00:00Z"));
  });

  it("steps days, weeks from Monday and months", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(weekOf("2026-12-03")).toBe("2026-11-30");
    expect(weekOf("2026-11-30")).toBe("2026-11-30");
    expect(weekOf("2026-12-06")).toBe("2026-11-30");
    expect(monthOf("2026-12-03")).toBe("2026-12-01");
  });
});

describe("rangeWindow", () => {
  const now = sec("2026-12-03T17:30:00Z"); // 12:30 pm in Toronto

  it("compares today with yesterday up to the same time", () => {
    const w = rangeWindow("today", now)!;
    expect(w.from).toBe(sec("2026-12-03T05:00:00Z"));
    expect(w.prevFrom).toBe(sec("2026-12-02T05:00:00Z"));
    expect(w.prevTo).toBe(sec("2026-12-02T17:30:00Z"));
  });

  it("covers 7 Toronto days, today included", () => {
    const w = rangeWindow("d7", now)!;
    expect(w.from).toBe(sec("2026-11-27T05:00:00Z"));
    expect(w.prevFrom).toBe(sec("2026-11-20T05:00:00Z"));
    expect(w.prevTo! - w.prevFrom!).toBe(now - w.from);
  });

  it("compares 14 Toronto days including today with the prior two weeks so far", () => {
    expect(rangeWindow("d14", now)).toMatchObject({
      from: sec("2026-11-20T05:00:00Z"),
      prevFrom: sec("2026-11-06T05:00:00Z"),
      prevTo: sec("2026-11-19T17:30:00Z"),
    });
  });

  it("rolls the last hour and day in whole minutes and hours, as drawn", () => {
    expect(rangeWindow("h1", now)).toMatchObject({
      from: now - 59 * 60,
      prevFrom: now - 59 * 60 - 3600,
      prevTo: now - 3600,
    });
    const day = rangeWindow("h24", now)!;
    expect(day.from).toBe(sec("2026-12-02T18:00:00Z"));
    expect(day.prevTo).toBe(now - 86_400);
  });

  it("has nothing to compare before the record began", () => {
    expect(rangeWindow("all", now)!.prevFrom).toBeNull();
    const early = rangeWindow("y1", sec("2025-06-01T12:00:00Z"))!;
    expect(early.prevFrom).toBeNull();
    expect(torontoDate(rangeWindow("all", now)!.from)).toBe(FIRST_DAY);
  });

  it("refuses ranges it doesn't know", () => {
    expect(rangeWindow("decade", now)).toBeNull();
  });
});

describe("off-Stripe payments", () => {
  it("each has a unique id, a real date and a positive amount", async () => {
    const { OFF_STRIPE } = await import("./off-stripe");
    const ids = new Set(OFF_STRIPE.map((p) => p.id));
    expect(ids.size).toBe(OFF_STRIPE.length);
    for (const p of OFF_STRIPE) {
      expect(p.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(p.date))).toBe(false);
      expect(p.usd).toBeGreaterThan(0);
    }
  });
});
