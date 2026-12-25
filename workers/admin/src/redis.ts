export interface RedisSecrets {
  UPSTASH_REDIS_REST_URL: string;
  UPSTASH_REDIS_REST_TOKEN: string;
}

/** One command to the site's state worker, which answers as Upstash's REST API did. */
export async function redis<T>(
  secrets: RedisSecrets,
  command: unknown[],
): Promise<T> {
  const response = await fetch(secrets.UPSTASH_REDIS_REST_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${secrets.UPSTASH_REDIS_REST_TOKEN}` },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await response.json()) as { result?: T; error?: string };
  if (!response.ok || body.error)
    throw new Error(body.error ?? `Redis ${response.status}`);
  return body.result as T;
}
