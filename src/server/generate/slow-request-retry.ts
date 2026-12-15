/** Retry a slow managed request once, after cancelling its connection.
 * An explicit fallback may also recover a failed first attempt. Cancellation
 * and the overall deadline always stop both attempts.
 */
export async function withSlowRequestRetry<T>(params: {
  signal: AbortSignal;
  retryAfterMs?: number;
  run: (signal: AbortSignal, attempt: number) => Promise<T>;
  retryOnError?: boolean;
  onRetry: (reason: "slow" | "error", error: unknown) => Promise<void>;
}): Promise<T> {
  params.signal.throwIfAborted();
  if (params.retryAfterMs === undefined) return params.run(params.signal, 1);

  const controller = new AbortController();
  const signal = AbortSignal.any([params.signal, controller.signal]);
  let timedOut = false;
  let failure: unknown;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(
      new DOMException("Model request was slow.", "TimeoutError"),
    );
  }, params.retryAfterMs);
  try {
    return await params.run(signal, 1);
  } catch (error) {
    params.signal.throwIfAborted();
    if (!timedOut && !params.retryOnError) throw error;
    failure = error;
  } finally {
    clearTimeout(timer);
  }

  await params.onRetry(timedOut ? "slow" : "error", failure);
  params.signal.throwIfAborted();
  return params.run(params.signal, 2);
}
