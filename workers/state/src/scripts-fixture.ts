import { Database } from "bun:sqlite";
import { onTestFinished } from "bun:test";
import { Store } from "./store";

export function fixture() {
  const db = new Database(":memory:", { strict: true });
  onTestFinished(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  let now = 1_790_000_000_000;
  const sql = {
    exec<T>(query: string, ...bindings: (string | number | null)[]) {
      if (bindings.length > 100) throw new Error("SQL binding limit exceeded");
      return db.query<T, typeof bindings>(query).all(...bindings);
    },
  };
  const store = new Store(sql, () => now);
  const call = db.transaction(store.call.bind(store));
  return {
    db,
    sql,
    store,
    call,
    now,
    advance(ms: number) {
      now += ms;
    },
  };
}
