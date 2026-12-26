/**
 * Small read-only requests. One deadline covers headers, the body and a
 * single retry for a dropped connection or a temporary gateway failure.
 * Never replay a write, a refusal or a response that specifies a wait.
 */
export async function readSiteData<T>(
  url: string,
  read: (response: Response) => Promise<T>,
  {
    signal,
    credentials,
    timeout = 15_000,
  }: {
    signal?: AbortSignal;
    credentials?: RequestCredentials;
    timeout?: number;
  } = {},
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException("The request timed out.", "TimeoutError"),
      ),
    timeout,
  );
  const request = () => fetch(url, { credentials, signal: controller.signal });
  try {
    controller.signal.throwIfAborted();
    let response: Response | undefined;
    try {
      response = await request();
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
    if (
      !response ||
      ([502, 503, 504].includes(response.status) &&
        !response.headers.has("retry-after"))
    ) {
      void response?.body?.cancel().catch(() => {});
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      controller.signal.throwIfAborted();
      response = await request();
    }
    return await read(response);
  } catch (error) {
    // Some browsers report any cancelled body read as AbortError. The caller
    // must distinguish a timeout from leaving the page.
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
