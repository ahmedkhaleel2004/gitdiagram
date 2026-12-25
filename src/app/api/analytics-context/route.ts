import { analyticsContext } from "~/lib/cloudflare-edge";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  // Our Workers derive these coarse codes from the address. Never return the raw IP.
  return Response.json(analyticsContext(request.headers), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
