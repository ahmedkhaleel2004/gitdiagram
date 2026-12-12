# Runtime state

One SQLite-backed Durable Object named `gitdiagram` owns the live data. Keeping
the keys together lets a single transaction claim a payment or reserve a quota
across several counters. The site uses the private `RUNTIME_STATE` binding.
Containers, scripts and the admin dashboard use the same object via POST to
`/` or `/pipeline` with a bearer token. The two legacy `UPSTASH_REDIS_REST_*`
settings hold that URL and token. Staging has its own Redis and no binding.

Only the commands the app uses are implemented. EVAL looks up the exact script
by SHA-256 and runs a fixed TypeScript handler. It never runs supplied code.
Each command or script commits atomically. Pipeline replies stay in order.
Expired keys are invisible immediately and removed in bounded batches.

Run `bun ci`, `bun run typecheck` and `bun test` here. Set `REDIS_TEST_URL` to
a disposable Redis 7 instance to also run the original Lua against the same
test vectors. CI does this. After a Lua change, update the handler and tests,
then run `bun workers/state/scripts/fingerprints.ts` from the repository root.
Keep the previous fingerprint and compatible handler during rolling deploys.
Deploy this worker first with `bun run deploy` here, using the existing
`STATE_TOKEN` secret. The site workflow does not deploy this worker.

A new object fails closed until its data is verified and its `state_meta`
row for `active` is set to `1`. Do not change the object name or bind a new
namespace on a live site. Roll back code against the same live object. The
old Upstash copy stopped receiving writes at cutover and cannot be used as a
live fallback. For data recovery use Cloudflare point-in-time recovery after
stopping writes and reconciling payment events.
