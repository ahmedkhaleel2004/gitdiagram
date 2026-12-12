// The commands used by GitDiagram. A caller wraps each command or entire
// script in transactionSync, including reads that lazily expire stale keys.
type Arg = string | number;
type Value = Arg | null;
interface Sql {
  exec<T extends Record<string, Value>>(
    query: string,
    ...bindings: Value[]
  ): Iterable<T>;
}

type Entry = {
  kind: "string" | "hash" | "zset" | "list";
  value: string | null;
  expires: number | null;
};

function syntax(condition: unknown): asserts condition {
  if (!condition) throw new Error("ERR syntax error");
}

function integer(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || String(n) !== value)
    throw new Error("ERR value is not an integer or out of range");
  return n;
}

function increment(value: string | null, delta: number) {
  const result = integer(value ?? "0") + delta;
  if (!Number.isSafeInteger(result))
    throw new Error("ERR increment would overflow");
  return result;
}

function score(s: string) {
  if (/^\+?inf$/i.test(s)) return Infinity;
  if (/^-inf$/i.test(s)) return -Infinity;
  if (
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s) ||
    !Number.isFinite(Number(s))
  )
    throw new Error("ERR value is not a valid float");
  return Number(s);
}

// Redis ranges include the stop index. Negative indexes start at the tail.
function range(start: string, stop: string, size: number) {
  const a = integer(start);
  const b = integer(stop);
  const first = a < 0 ? Math.max(0, size + a) : a;
  const last = b < 0 ? size + b : Math.min(size - 1, b);
  return { first, last, count: Math.max(0, last - first + 1) };
}

function placeholders(count: number) {
  return Array(count).fill("?").join(",");
}

export class Store {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS entries (
      name TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT, expires INTEGER
    ) WITHOUT ROWID`);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS expiry ON entries(expires) WHERE expires IS NOT NULL",
    );
    // Durable Objects enforces foreign keys. Replacing or expiring a key
    // must remove all members before its name can be reused.
    sql.exec(`CREATE TABLE IF NOT EXISTS fields (
      name TEXT REFERENCES entries(name) ON DELETE CASCADE,
      field TEXT, value TEXT NOT NULL, PRIMARY KEY (name, field)
    ) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS scores (
      name TEXT REFERENCES entries(name) ON DELETE CASCADE,
      member TEXT, score REAL NOT NULL, PRIMARY KEY (name, member)
    ) WITHOUT ROWID`);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS by_score ON scores(name, score, member)",
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS items (
      name TEXT REFERENCES entries(name) ON DELETE CASCADE,
      position INTEGER, value TEXT NOT NULL, PRIMARY KEY (name, position)
    ) WITHOUT ROWID`);
  }

  reap(limit: number): void {
    syntax(Number.isSafeInteger(limit) && limit >= 0);
    this.sql.exec(
      `DELETE FROM entries WHERE name IN (
      SELECT name FROM entries WHERE expires <= ? ORDER BY expires LIMIT ?
    )`,
      this.now(),
      limit,
    );
  }

  private entry(name: string, now: number): Entry | undefined {
    const [entry] = this.sql.exec<Entry>(
      "SELECT kind, value, expires FROM entries WHERE name = ?",
      name,
    );
    if (entry && entry.expires !== null && entry.expires <= now) {
      this.remove(name);
      return undefined;
    }
    return entry;
  }

  private remove(name: string) {
    this.sql.exec("DELETE FROM entries WHERE name = ?", name);
  }

  private count(query: string, ...args: Value[]) {
    return [
      ...this.sql.exec<{ n: number }>(
        `SELECT count(*) AS n FROM ${query}`,
        ...args,
      ),
    ][0]!.n;
  }

  private set(
    name: string,
    args: string[],
    entry: Entry | undefined,
    now: number,
  ) {
    syntax(args.length >= 1);
    let condition: "NX" | "XX" | undefined;
    let expires: number | null = null;
    for (let i = 1; i < args.length; i++) {
      const opt = args[i]!.toUpperCase();
      if (opt === "NX" || opt === "XX") {
        syntax(!condition);
        condition = opt;
      } else {
        syntax(
          (opt === "EX" || opt === "PX") &&
            expires === null &&
            i + 1 < args.length,
        );
        const ttl = integer(args[++i]!);
        expires = now + ttl * (opt === "EX" ? 1000 : 1);
        if (ttl <= 0 || !Number.isSafeInteger(expires))
          throw new Error("ERR invalid expire time in SET");
      }
    }
    if ((condition === "NX" && entry) || (condition === "XX" && !entry))
      return null;
    // REPLACE cascades to child rows when overwriting a collection.
    this.sql.exec(
      "INSERT OR REPLACE INTO entries(name, kind, value, expires) VALUES (?, 'string', ?, ?)",
      name,
      args[0]!,
      expires,
    );
    return "OK";
  }

  // Use bounded IN queries under the Durable Object binding limit (100).
  // Preserve input order, duplicates and missing fields in the result.
  private multiGet(names: string[], now: number, hash?: string) {
    syntax(names.length > 0);
    const result = new Map<string, string>();
    for (let i = 0; i < names.length; i += 99) {
      const batch = names.slice(i, i + 99);
      const params = placeholders(batch.length);
      const query =
        hash === undefined
          ? `SELECT name, value FROM entries WHERE kind = 'string' AND (expires IS NULL OR expires > ?) AND name IN (${params})`
          : `SELECT field AS name, value FROM fields WHERE name = ? AND field IN (${params})`;
      for (const row of this.sql.exec<{ name: string; value: string }>(
        query,
        hash ?? now,
        ...batch,
      ))
        result.set(row.name, row.value);
    }
    return names.map((key) => result.get(key) ?? null);
  }

  private writePairs(name: string, args: string[], kind: "hash" | "zset") {
    syntax(args.length > 0 && args.length % 2 === 0);
    const hash = kind === "hash";
    const table = hash ? "fields" : "scores";
    const field = hash ? "field" : "member";
    const value = hash ? "value" : "score";
    const pairs = new Map<string, Arg>();
    for (let i = 0; i < args.length; i += 2) {
      if (hash) pairs.set(args[i]!, args[i + 1]!);
      else pairs.set(args[i + 1]!, score(args[i]!));
    }
    const members = [...pairs.keys()];
    let added = members.length;
    for (let i = 0; i < members.length; i += 33) {
      const batch = members.slice(i, i + 33);
      added -= this.count(
        `${table} WHERE name = ? AND ${field} IN (${placeholders(batch.length)})`,
        name,
        ...batch,
      );
      this.sql.exec(
        `INSERT INTO ${table}(name, ${field}, ${value}) VALUES ${batch.map(() => "(?,?,?)").join(",")}
        ON CONFLICT(name, ${field}) DO UPDATE SET ${value} = excluded.${value}`,
        ...batch.flatMap((key) => [name, key, pairs.get(key)!]),
      );
    }
    return added;
  }

  private prune(name: string, table: "fields" | "items" | "scores") {
    this.sql.exec(
      `DELETE FROM entries WHERE name = ? AND NOT EXISTS (SELECT 1 FROM ${table} WHERE name = ?)`,
      name,
      name,
    );
  }

  private deleteMembers(
    name: string,
    members: string[],
    table: "fields" | "scores",
  ) {
    syntax(members.length);
    const field = table === "fields" ? "field" : "member";
    let removed = 0;
    for (let i = 0; i < members.length; i += 99) {
      const batch = members.slice(i, i + 99);
      removed += [
        ...this.sql.exec(
          `DELETE FROM ${table} WHERE name = ? AND ${field} IN (${placeholders(batch.length)}) RETURNING 1`,
          name,
          ...batch,
        ),
      ].length;
    }
    if (removed) this.prune(name, table);
    return removed;
  }

  private hash(command: string, name: string, args: string[]) {
    switch (command) {
      case "HSET":
        return this.writePairs(name, args, "hash");
      case "HDEL":
        return this.deleteMembers(name, args, "fields");
      case "HMGET":
        return this.multiGet(args, 0, name);
      case "HGET":
      case "HEXISTS":
      case "HINCRBY": {
        syntax(args.length === (command === "HINCRBY" ? 2 : 1));
        const [row] = this.sql.exec<{ value: string }>(
          "SELECT value FROM fields WHERE name = ? AND field = ?",
          name,
          args[0]!,
        );
        if (command === "HEXISTS") return row ? 1 : 0;
        if (command === "HGET") return row?.value ?? null;
        const n = increment(row?.value ?? null, integer(args[1]!));
        this.sql.exec(
          "INSERT OR REPLACE INTO fields(name, field, value) VALUES (?, ?, ?)",
          name,
          args[0]!,
          String(n),
        );
        return n;
      }
      case "HLEN":
        syntax(!args.length);
        return this.count("fields WHERE name = ?", name);
      case "HVALS":
      case "HGETALL": {
        syntax(!args.length);
        const out: string[] = [];
        for (const row of this.sql.exec<{ field: string; value: string }>(
          "SELECT field, value FROM fields WHERE name = ?",
          name,
        )) {
          if (command === "HGETALL") out.push(row.field);
          out.push(row.value);
        }
        return out;
      }
      default:
        throw new Error("ERR unsupported hash command");
    }
  }

  private sortedSet(command: string, name: string, args: string[]) {
    if (command === "ZADD") return this.writePairs(name, args, "zset");
    if (command === "ZREM") return this.deleteMembers(name, args, "scores");
    if (command === "ZCARD") {
      syntax(!args.length);
      return this.count("scores WHERE name = ?", name);
    }
    syntax(args.length >= 2);
    let where = "scores WHERE name = ?";
    const params: Value[] = [name];
    let offset = 0;
    let limit = -1;
    if (command === "ZRANGE") {
      const indexes = range(args[0]!, args[1]!, this.count(where, name));
      offset = indexes.first;
      limit = indexes.count;
    } else {
      for (let i = 0; i < 2; i++) {
        const bound = args[i]!;
        const exclusive = bound.startsWith("(");
        where += ` AND score ${i ? "<" : ">"}${exclusive ? "" : "="} ?`;
        params.push(score(exclusive ? bound.slice(1) : bound));
      }
      if (command === "ZCOUNT" || command === "ZREMRANGEBYSCORE") {
        syntax(args.length === 2);
        const count = this.count(where, ...params);
        if (count && command === "ZREMRANGEBYSCORE") {
          this.sql.exec(`DELETE FROM ${where}`, ...params);
          this.prune(name, "scores");
        }
        return count;
      }
      syntax(command === "ZRANGEBYSCORE");
    }
    let withScores = false;
    for (let i = 2; i < args.length; i++) {
      const opt = args[i]!.toUpperCase();
      if (opt === "WITHSCORES") withScores = true;
      else {
        syntax(
          command === "ZRANGEBYSCORE" && opt === "LIMIT" && i + 2 < args.length,
        );
        offset = integer(args[++i]!);
        limit = integer(args[++i]!);
      }
    }
    const out: string[] = [];
    if (offset < 0 || !limit) return out;
    for (const row of this.sql.exec<{ member: string; score: number }>(
      `SELECT member, score FROM ${where} ORDER BY score, member LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    )) {
      out.push(row.member);
      if (withScores)
        out.push(
          Number.isFinite(row.score)
            ? String(row.score)
            : row.score < 0
              ? "-inf"
              : "inf",
        );
    }
    return out;
  }

  private list(command: string, name: string, args: string[]) {
    // Lists only grow at the ends and trim to a contiguous interval.
    const bounds = (direction: "ASC" | "DESC") =>
      [
        ...this.sql.exec<{ position: number }>(
          `SELECT position FROM items WHERE name = ? ORDER BY position ${direction} LIMIT 1`,
          name,
        ),
      ][0]?.position;
    const head = bounds("ASC") ?? 0;
    const tail = bounds("DESC") ?? -1;
    const size = tail - head + 1;
    if (command === "LPUSH" || command === "RPUSH") {
      syntax(args.length);
      let pos = command === "LPUSH" ? head : tail;
      for (const item of args)
        this.sql.exec(
          "INSERT INTO items(name, position, value) VALUES (?, ?, ?)",
          name,
          command === "LPUSH" ? --pos : ++pos,
          item,
        );
      return size + args.length;
    }
    syntax(args.length === 2);
    const { first, last } = range(args[0]!, args[1]!, size);
    if (command === "LTRIM") {
      this.sql.exec(
        "DELETE FROM items WHERE name = ? AND position NOT BETWEEN ? AND ?",
        name,
        head + first,
        head + last,
      );
      this.prune(name, "items");
      return "OK";
    }
    syntax(command === "LRANGE");
    return [
      ...this.sql.exec<{ value: string }>(
        "SELECT value FROM items WHERE name = ? AND position BETWEEN ? AND ? ORDER BY position",
        name,
        head + first,
        head + last,
      ),
    ].map((row) => row.value);
  }

  // The Redis integration tests enumerate their own keys by prefix.
  private keys(scan: boolean, args: string[], now: number) {
    syntax(scan ? args.length % 2 === 1 : args.length === 1);
    const offset = scan ? integer(args[0]!) : 0;
    let limit = scan ? 10 : -1;
    let pattern = scan ? "*" : args[0]!;
    for (let i = 1; i < args.length; i += 2) {
      const opt = args[i]!.toUpperCase();
      if (opt === "MATCH") pattern = args[i + 1]!;
      else {
        syntax(opt === "COUNT");
        limit = integer(args[i + 1]!);
      }
    }
    syntax(offset >= 0 && (!scan || limit > 0));
    const keys = [
      ...this.sql.exec<{ name: string }>(
        `SELECT name FROM entries
      WHERE name GLOB ? AND (expires IS NULL OR expires > ?) ORDER BY name LIMIT ? OFFSET ?`,
        pattern,
        now,
        limit,
        offset,
      ),
    ].map((row) => row.name);
    return scan
      ? [keys.length < limit ? "0" : String(offset + limit), keys]
      : keys;
  }

  call(command: string, ...input: Arg[]): unknown {
    const cmd = command.toUpperCase();
    const now = this.now();
    const all = input.map(String);
    if (cmd === "PING") {
      syntax(all.length <= 1);
      return all[0] ?? "PONG";
    }
    if (cmd === "DBSIZE") {
      syntax(!all.length);
      return this.count("entries WHERE expires IS NULL OR expires > ?", now);
    }
    syntax(all.length);
    if (cmd === "SCAN" || cmd === "KEYS")
      return this.keys(cmd === "SCAN", all, now);
    if (cmd === "MGET") return this.multiGet(all, now);
    if (cmd === "DEL" || cmd === "EXISTS") {
      let found = 0;
      for (const key of all) {
        if (!this.entry(key, now)) continue;
        found++;
        if (cmd === "DEL") this.remove(key);
      }
      return found;
    }
    const name = all[0]!;
    const args = all.slice(1);
    const entry = this.entry(name, now);
    if (cmd === "SET") return this.set(name, args, entry, now);
    if (cmd === "TYPE" || cmd === "TTL" || cmd === "PTTL") {
      syntax(!args.length);
      if (cmd === "TYPE") return entry?.kind ?? "none";
      if (!entry) return -2;
      if (entry.expires === null) return -1;
      const remaining = entry.expires - now;
      return cmd === "TTL" ? Math.round(remaining / 1000) : remaining;
    }
    if (cmd === "EXPIRE" || cmd === "PEXPIRE" || cmd === "PEXPIREAT") {
      syntax(args.length === 1);
      const ttl = integer(args[0]!);
      const expires =
        cmd === "PEXPIREAT" ? ttl : now + ttl * (cmd === "EXPIRE" ? 1000 : 1);
      syntax(Number.isSafeInteger(expires));
      if (!entry) return 0;
      if (expires <= now) this.remove(name);
      else
        this.sql.exec(
          "UPDATE entries SET expires = ? WHERE name = ?",
          expires,
          name,
        );
      return 1;
    }
    const kind = cmd.startsWith("H")
      ? "hash"
      : cmd.startsWith("Z")
        ? "zset"
        : ["LPUSH", "RPUSH", "LTRIM", "LRANGE"].includes(cmd)
          ? "list"
          : "string";
    if (entry && entry.kind !== kind)
      throw new Error(
        "WRONGTYPE Operation against a key holding the wrong kind of value",
      );
    if (!entry && ["HSET", "HINCRBY", "ZADD", "LPUSH", "RPUSH"].includes(cmd))
      this.sql.exec(
        "INSERT INTO entries(name, kind) VALUES (?, ?)",
        name,
        kind,
      );
    if (kind === "hash") return this.hash(cmd, name, args);
    if (kind === "zset") return this.sortedSet(cmd, name, args);
    if (kind === "list") return this.list(cmd, name, args);
    syntax(!args.length);
    switch (cmd) {
      case "GET":
      case "GETDEL":
        if (entry && cmd === "GETDEL") this.remove(name);
        return entry?.value ?? null;
      case "INCR":
      case "DECR": {
        const n = increment(entry?.value ?? null, cmd === "INCR" ? 1 : -1);
        this.sql.exec(
          `INSERT INTO entries(name, kind, value) VALUES (?, 'string', ?)
          ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
          name,
          String(n),
        );
        return n;
      }
      default:
        throw new Error("ERR unsupported state command");
    }
  }
}
