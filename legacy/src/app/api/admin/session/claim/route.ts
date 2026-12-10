import { emitLiveEvent, requestOrigin } from "~/server/admin/live-events";
import {
  adminSessionCookie,
  adminToolsCookie,
  claimSessionTicket,
  createAdminSession,
} from "~/server/admin/operator";
import { errorText, logEvent } from "~/server/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (text: string, status: number) =>
  new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });

/**
 * Opens operator mode in this browser from a one-time link (see the ticket
 * route): signs it in, turns the operator tools on, and goes home.
 */
export async function GET(request: Request): Promise<Response> {
  const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
  let valid: boolean;
  try {
    valid = await claimSessionTicket(ticket);
  } catch (error) {
    logEvent("error", "admin.ticket_claim_failed", { error: errorText(error) });
    return page("Redis could not be reached. Open the link again.", 503);
  }
  if (!valid)
    return page(
      "This link was used already or ran out. Make a new one from the dashboard.",
      403,
    );
  const session = await createAdminSession();
  if (!session) return page("Operator mode is not set up here.", 503);
  void emitLiveEvent({ kind: "admin.signed_in", ...requestOrigin(request) });
  const headers = new Headers({
    Location: "/",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  headers.append(
    "Set-Cookie",
    adminSessionCookie(session.value, session.maxAgeSeconds),
  );
  headers.append("Set-Cookie", adminToolsCookie(true));
  return new Response(null, { status: 303, headers });
}
