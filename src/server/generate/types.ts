import { z } from "zod";
import type { DiagramStreamMessage } from "~/features/diagram/types";
import { readJsonBody } from "~/server/http/same-origin-json";

export const MAX_GENERATION_REQUEST_BYTES = 16 * 1024;

export const githubUsernameSchema = z
  .string()
  .trim()
  .min(1)
  .max(39)
  // An underscore: a company's managed accounts are "name_company". A final
  // hyphen: accounts made before GitHub stopped allowing one.
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/u);
export const githubRepoSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9._-]+$/u)
  // "." and ".." are legal under the character rule but resolve away when
  // interpolated into a GitHub API path, retargeting the request.
  .refine((value) => value !== "." && value !== "..");
/** The two fields that name a repository in a request. */
export const repositoryFields = {
  username: githubUsernameSchema,
  repo: githubRepoSchema,
};
export const credentialSchema = z.string().trim().min(1).max(2_048);

export const generationSessionIdSchema = z.uuid();
export const generationCancelTokenSchema = z.uuid();

const generateRequestSchema = z
  .strictObject({
    ...repositoryFields,
    api_key: credentialSchema.optional(),
    github_pat: credentialSchema.optional(),
    session_id: generationSessionIdSchema.optional(),
    cancel_token: generationCancelTokenSchema.optional(),
  })
  .refine(
    ({ cancel_token: cancelToken, session_id: sessionId }) =>
      Boolean(cancelToken) === Boolean(sessionId),
    { message: "session_id and cancel_token must be provided together." },
  );

type GenerateRequest = z.infer<typeof generateRequestSchema>;

export type GenerateRequestParseResult =
  | { success: true; data: GenerateRequest }
  | {
      success: false;
      status: 400 | 413 | 415;
      error: string;
      errorCode: "VALIDATION_ERROR" | "PAYLOAD_TOO_LARGE";
    };

export async function parseGenerateRequest(
  request: Request,
): Promise<GenerateRequestParseResult> {
  const body = await readJsonBody(request, {
    schema: generateRequestSchema,
    maxBytes: MAX_GENERATION_REQUEST_BYTES,
  });
  return body.success
    ? body
    : {
        ...body,
        errorCode:
          body.status === 413 ? "PAYLOAD_TOO_LARGE" : "VALIDATION_ERROR",
      };
}

/** What every event stream is sent with. */
export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff",
};

export function sseMessage(payload: DiagramStreamMessage): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}
