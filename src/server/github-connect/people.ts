import "server-only";

import { logEvent } from "~/server/log";
import { upstashEval } from "~/server/storage/upstash";

import type { GitHubUser } from "./oauth";

/**
 * Everyone who signs in with GitHub: their public GitHub profile (never the
 * token), one hash field per GitHub user id, for the operator's dashboard.
 * The privacy page says so.
 */
const PEOPLE_KEY = "people:v1";

// KEYS[1]: the hash. ARGV[1]: the id, ARGV[2]: the profile JSON, ARGV[3]: now (ms).
// Keeps when the person first signed in and how many times.
const RECORD_SCRIPT = `
local old = redis.call("HGET", KEYS[1], ARGV[1])
local first, n = ARGV[3], 0
if old then
  local ok, prev = pcall(cjson.decode, old)
  if ok and prev then
    first = prev.first or first
    n = prev.n or 0
  end
end
local row = cjson.decode(ARGV[2])
row.first = tonumber(first)
row.last = tonumber(ARGV[3])
row.n = n + 1
redis.call("HSET", KEYS[1], ARGV[1], cjson.encode(row))
redis.call("ZADD", KEYS[3], redis.call("INCR", KEYS[2]), ARGV[1])
return row.n
`;

/** Best effort: a sign-in never fails because this could not be written. */
export async function recordSignIn(user: GitHubUser): Promise<void> {
  try {
    await upstashEval<number>({
      script: RECORD_SCRIPT,
      keys: [PEOPLE_KEY, PEOPLE_KEY + ":revision", PEOPLE_KEY + ":changes"],
      args: [
        String(user.id),
        JSON.stringify({ id: user.id, login: user.login, ...user.profile }),
        Date.now(),
      ],
    });
  } catch (error) {
    logEvent("warn", "github_connect.people_write_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
