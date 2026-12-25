import { createHash, timingSafeEqual } from "node:crypto";

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Compares digests, so neither the content nor the length leaks in timing. */
export function sameText(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** Whether the request carries `secret` as its bearer token. No secret, no. */
export function hasBearer(request: Request, secret?: string | null): boolean {
  return (
    Boolean(secret) &&
    sameText(request.headers.get("authorization") ?? "", `Bearer ${secret}`)
  );
}

/** Whether our own cron, container or script sent this. False when unset. */
export const hasCronSecret = (request: Request): boolean =>
  hasBearer(request, process.env.CRON_SECRET?.trim());

/** The 401 for an internal route called without CRON_SECRET, else null. */
export function cronRefusal(request: Request): Response | null {
  if (hasCronSecret(request)) return null;
  return Response.json(
    { ok: false, error: "Unauthorized." },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}
