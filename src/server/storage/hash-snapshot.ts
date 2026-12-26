// Shared by the site and the standalone admin service. Each writer records
// the last revision of each field in the same Lua script as its HSET.
// A repeat edit moves that field forward, so this never grows past the hash.
export type HashSnapshot = {
  revision: number;
  syncedAt: number;
  rows: Record<string, string>;
};

type Command = <T>(args: unknown[]) => Promise<T>;

export async function readHashSnapshot(
  command: Command,
  key: string,
  previous?: HashSnapshot | null,
): Promise<HashSnapshot> {
  // Read the cursor FIRST. A racing write can be read twice but never skipped.
  const revision = Number(
    await command<string | null>(["GET", key + ":revision"]),
  );
  if (!Number.isSafeInteger(revision) || revision < 0)
    throw new Error("Invalid hash revision");

  // Periodically reconcile older writers and any out-of-band corrections.
  const now = Date.now();
  if (
    previous &&
    now - previous.syncedAt < 6 * 60 * 60_000 &&
    previous.revision <= revision
  ) {
    if (previous.revision === revision) return previous;
    const fields = await command<string[]>([
      "ZRANGEBYSCORE",
      key + ":changes",
      previous.revision + 1,
      revision,
    ]);
    // A later edit can move a field beyond this revision. It will be read
    // on the next poll. A missing change index calls for a complete refresh.
    if (fields.length && fields.length <= 500) {
      const values = await command<(string | null)[]>([
        "HMGET",
        key,
        ...fields,
      ]);
      if (values.length === fields.length && values.every((v) => v !== null)) {
        const rows = { ...previous.rows };
        fields.forEach((field, i) => {
          rows[field] = values[i]!;
        });
        return { revision, syncedAt: previous.syncedAt, rows };
      }
    }
  }
  // REST returns alternating fields and values, RESP3 returns a map.
  const flat = await command<string[] | Record<string, string>>([
    "HGETALL",
    key,
  ]);
  if (!Array.isArray(flat)) return { revision, syncedAt: now, rows: flat };
  const rows: Record<string, string> = {};
  for (let i = 0; i < flat.length; i += 2) rows[flat[i]!] = flat[i + 1]!;
  return { revision, syncedAt: now, rows };
}
