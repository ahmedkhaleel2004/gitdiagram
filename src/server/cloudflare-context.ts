// On Cloudflare Workers (the OpenNext build) the adapter keeps the request's
// bindings behind a global symbol. Undefined everywhere else, which is how
// server code tells the two platforms apart.

interface AssetFetcher {
  fetch(input: string | URL): Promise<Response>;
}

interface CloudflareContext {
  env: {
    ASSETS?: AssetFetcher;
    /** The site's own Worker (wrangler.server.jsonc). */
    WORKER_SELF_REFERENCE?: { fetch(request: Request): Promise<Response> };
    VIDEO_FEEDBACK_EMAIL?: {
      send(message: {
        from: { email: string; name: string };
        to: string;
        subject: string;
        text: string;
        replyTo?: string;
      }): Promise<{ messageId: string }>;
    };
  } & Record<string, unknown>;
  ctx?: { waitUntil(promise: Promise<unknown>): void };
  cf?: { country?: string };
}

export function cloudflareContext(): CloudflareContext | undefined {
  return (globalThis as Record<symbol, unknown>)[
    Symbol.for("__cloudflare-context__")
  ] as CloudflareContext | undefined;
}
