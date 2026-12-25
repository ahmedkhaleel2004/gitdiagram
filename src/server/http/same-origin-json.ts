import type { ZodType } from "zod";

import { isSameOriginRequest } from "~/server/http/same-origin";

export const NO_STORE_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

type SameOriginJsonRequestOptions<T> = {
  schema: ZodType<T>;
  maxBytes: number;
  crossOriginError: string;
};

export type SameOriginJsonRequestResult<T> =
  { success: true; data: T } | { success: false; response: Response };

export function jsonErrorResponse(error: string, status: number): Response {
  return Response.json(
    { ok: false, error },
    { status, headers: NO_STORE_RESPONSE_HEADERS },
  );
}

function isApplicationJson(contentType: string | null): boolean {
  return (
    contentType?.split(";", 1)[0]?.trim().toLowerCase() === "application/json"
  );
}

type JsonBodyResult<T> =
  | { success: true; data: T }
  | { success: false; status: 400 | 413 | 415; error: string };

/** The JSON body, checked. Says nothing about where the request came from. */
export async function readJsonBody<T>(
  request: Request,
  { schema, maxBytes }: { schema: ZodType<T>; maxBytes: number },
): Promise<JsonBodyResult<T>> {
  const refuse = (status: 400 | 413 | 415, error: string) => ({
    success: false as const,
    status,
    error,
  });
  if (!isApplicationJson(request.headers.get("content-type"))) {
    return refuse(415, "Content-Type must be application/json.");
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return refuse(413, "Request payload is too large.");
  }

  let payload: unknown;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > maxBytes) {
      return refuse(413, "Request payload is too large.");
    }
    payload = JSON.parse(body) as unknown;
  } catch {
    return refuse(400, "Invalid request payload.");
  }

  const parsed = schema.safeParse(payload);
  return parsed.success
    ? { success: true, data: parsed.data }
    : refuse(400, "Invalid request payload.");
}

export async function parseSameOriginJsonRequest<T>(
  request: Request,
  options: SameOriginJsonRequestOptions<T>,
): Promise<SameOriginJsonRequestResult<T>> {
  if (!isSameOriginRequest(request)) {
    return {
      success: false,
      response: jsonErrorResponse(options.crossOriginError, 403),
    };
  }
  const body = await readJsonBody(request, options);
  return body.success
    ? body
    : { success: false, response: jsonErrorResponse(body.error, body.status) };
}
