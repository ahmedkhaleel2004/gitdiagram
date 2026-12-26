/** Retry a slow managed request once, after cancelling its connection.
 * An explicit fallback may also recover a failed first attempt. Cancellation
 * and the overall deadline always stop both attempts.
 */
export async function withSlowRequestRetry<T>(params: {
  signal: AbortSignal;
  retryAfterMs?: number;
  extendOnProgress?: { idleMs: number; maxMs: number };
  run: (
    signal: AbortSignal,
    attempt: number,
    progress?: () => void,
  ) => Promise<T>;
  retryOnError?: (error: unknown) => boolean;
  onRetry: (reason: "slow" | "error", error: unknown) => Promise<void>;
}): Promise<T> {
  params.signal.throwIfAborted();
  if (params.retryAfterMs === undefined) return params.run(params.signal, 1);

  const controller = new AbortController();
  const signal = AbortSignal.any([params.signal, controller.signal]);
  let timedOut = false;
  let failure: unknown;
  const startedAt = Date.now();
  let deadline = startedAt + params.retryAfterMs;
  const extension = params.extendOnProgress;
  // Update a timestamp per chunk. Only reschedule when the timer wakes up.
  const progress = extension
    ? () => {
        deadline = Math.min(
          startedAt + extension.maxMs,
          Math.max(deadline, Date.now() + extension.idleMs),
        );
      }
    : undefined;
  const checkDeadline = () => {
    const remaining = deadline - Date.now();
    if (progress && remaining > 0) {
      timer = setTimeout(checkDeadline, remaining);
      return;
    }
    timedOut = true;
    controller.abort(
      new DOMException("Model request was slow.", "TimeoutError"),
    );
  };
  let timer = setTimeout(checkDeadline, params.retryAfterMs);
  try {
    return await params.run(signal, 1, progress);
  } catch (error) {
    params.signal.throwIfAborted();
    if (!timedOut && !params.retryOnError?.(error)) throw error;
    failure = error;
  } finally {
    clearTimeout(timer);
  }

  await params.onRetry(timedOut ? "slow" : "error", failure);
  params.signal.throwIfAborted();
  return params.run(params.signal, 2);
}
