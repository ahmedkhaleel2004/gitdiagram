import OpenAI from "openai";
export function savantClient() {
  if (!process.env.OPENROUTER_API_KEY) throw Error("Missing OpenRouter key");
  return new OpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: "https://openrouter.ai/api/v1",
    maxRetries: 0,
    timeout: 240000,
  });
}

import { Database } from "bun:sqlite";
import { join } from "node:path";
// Reserve an upper bound before sending, even when several runners are active.
// An interrupted stream keeps its reservation until checked against billing.
export function reserve(request: unknown, label: string) {
  const db = new Database(join(import.meta.dir, "out", "budget.sqlite"));
  db.exec(
    "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, label TEXT, usd REAL, settled INTEGER, generation TEXT)",
  );
  const limit =
    Math.min(4194304, Buffer.byteLength(JSON.stringify(request)) + 16384) *
      5e-8 +
    (request as { max_tokens: number }).max_tokens * 2.5e-7;
  const id = db
    .transaction(() => {
      const { spent } = db
        .query("SELECT coalesce(sum(usd),0) spent FROM ledger")
        .get() as { spent: number };
      if (spent + limit > 0.5)
        throw Error("Insufficient benchmark budget for reservation");
      return db.run(
        "INSERT INTO ledger(label,usd,settled) VALUES(?,?,0)",
        label,
        limit,
      ).lastInsertRowid;
    })
    .immediate();
  return (usd: number, generation: string) => {
    if (!Number.isFinite(usd) || usd < 0) throw Error("Invalid cost");
    db.run(
      "UPDATE ledger SET usd=?,settled=1,generation=? WHERE id=?",
      usd,
      generation,
      id,
    );
    db.close();
  };
}
