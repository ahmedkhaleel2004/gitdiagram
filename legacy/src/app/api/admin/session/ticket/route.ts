import {
  createSessionTicket,
  verifyAdminRequest,
} from "~/server/admin/operator";
import { isSameOriginRequest } from "~/server/http/same-origin";
import {
  jsonErrorResponse,
  NO_STORE_RESPONSE_HEADERS,
} from "~/server/http/same-origin-json";
import { errorText, logEvent } from "~/server/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A one-time link secret for operator mode in a browser. The dashboard on
 * the operator's server asks for one and opens /api/admin/session/claim.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request))
    return jsonErrorResponse("Ask from GitDiagram.", 403);
  if (!(await verifyAdminRequest(request)))
    return jsonErrorResponse("Sign in first.", 401);
  try {
    return Response.json(
      { ok: true, ticket: await createSessionTicket() },
      { headers: NO_STORE_RESPONSE_HEADERS },
    );
  } catch (error) {
    logEvent("error", "admin.ticket_failed", { error: errorText(error) });
    return jsonErrorResponse("Redis could not be reached. Try again.", 503);
  }
}
