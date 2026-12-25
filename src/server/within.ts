/** What `within` rejects with once its time is up. */
export class TooLate extends Error {}

/**
 * Waits at most `ms` for `promise`; rejects with a TooLate saying `message`
 * after. The work itself carries on.
 */
export function within<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TooLate(message)), Math.max(0, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
