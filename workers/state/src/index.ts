import { DurableObject } from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";
import { Store } from "./store";
import { execute, parse, type Batch } from "./commands";

export interface Env {
  STATE: DurableObjectNamespace;
  STATE_TOKEN: string;
}

export function authorized(request: Request, token: string | undefined) {
  if (!token || token.length < 32) return false;
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function unavailable() {
  return Response.json({ error: "State unavailable" }, { status: 503 });
}

export function target(env: Env, name = "gitdiagram") {
  return env.STATE.get(env.STATE.idFromName(name));
}

// Workers call the object through a private binding. Only the containers,
// scripts and operator dashboard need this authenticated HTTP entry point.
export default {
  async fetch(request: Request, env: Env) {
    const path = new URL(request.url).pathname;
    if (
      request.method !== "POST" ||
      !["/", "/pipeline"].includes(path) ||
      !authorized(request, env.STATE_TOKEN)
    )
      return new Response(null, { status: 404 });
    return target(env).fetch("https://state.internal" + path, {
      method: "POST",
      body: request.body,
    });
  },
} satisfies ExportedHandler<Env>;

export class RuntimeState extends DurableObject<Env> {
  protected readonly store: Store;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store(ctx.storage.sql);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS state_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    ctx.blockConcurrencyWhile(async () => {
      if (this.active() && (await ctx.storage.getAlarm()) === null)
        await ctx.storage.setAlarm(Date.now() + 60_000);
    });
  }

  // A missing binding or an empty replacement must not reset the daily
  // allowance, forget paid sessions or present an empty directory.
  protected active() {
    return (
      this.ctx.storage.sql
        .exec("SELECT 1 FROM state_meta WHERE name='active' AND value='1'")
        .toArray().length === 1
    );
  }

  protected run(batch: Batch): Response | Promise<Response> {
    if (!this.active()) return unavailable();
    return Response.json(execute(batch, this.store, this.ctx.storage));
  }

  override async fetch(request: Request) {
    let batch: Batch;
    try {
      batch = parse(
        await request.json(),
        new URL(request.url).pathname === "/pipeline",
      );
    } catch {
      return Response.json(
        { error: "Malformed state request" },
        { status: 400 },
      );
    }
    return this.run(batch);
  }

  override async alarm() {
    if (!this.active()) return;
    this.store.reap(1000);
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
}
