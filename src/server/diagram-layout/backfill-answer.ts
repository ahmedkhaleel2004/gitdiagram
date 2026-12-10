/*
 * What scripts/backfill-diagram-layouts.ts makes of one answer from the
 * internal layout route. Plain code, no `server-only`, so the script (and
 * its test) can import it.
 *
 *   done   laid out for this very version, no public diagram, or refused by
 *          this release: written to --done, never asked again by a rerun
 *   retry  the instance was busy (a film rendering, a full queue): ask again
 *          after `waitMs`
 *   fatal  the site or its containers are not right for this run (wrong
 *          secret, another layout version, failing): enough in a row stop it
 *   skip   nothing to do for this one, nothing wrong with the run
 */

export type BackfillVerdict =
  | { kind: "done" | "fatal" | "skip"; outcome: string }
  | { kind: "retry"; outcome: string; waitMs: number };

export interface BackfillAnswerBody {
  status?: string;
  version?: string;
  reason?: string;
  error?: string;
}

const LONGEST_WAIT_MS = 60_000;

export function judgeBackfillAnswer(
  status: number,
  body: BackfillAnswerBody,
  version: string,
  retryAfter: string | null = null,
): BackfillVerdict {
  const said = (body.reason ?? body.error ?? "").slice(0, 200);
  if (status >= 200 && status < 300)
    return body.version === version
      ? { kind: "done", outcome: body.status ?? "ok" }
      : {
          kind: "fatal",
          outcome: `answered for version ${body.version ?? "none"}, not ${version}`,
        };
  if (status === 404)
    return { kind: "done", outcome: `404 ${said || "no public diagram"}` };
  if (status === 422) return { kind: "done", outcome: `refused: ${said}` };
  if (status === 503 || status === 429) {
    const seconds = Number(retryAfter);
    return {
      kind: "retry",
      outcome: `${status} ${said}`.trim(),
      waitMs:
        Number.isFinite(seconds) && seconds > 0
          ? Math.min(LONGEST_WAIT_MS, seconds * 1000)
          : 30_000,
    };
  }
  if (status === 401 || status === 403 || status === 409 || status >= 500)
    return { kind: "fatal", outcome: `${status} ${said}`.trim() };
  return { kind: "skip", outcome: `${status} ${said}`.trim() };
}
