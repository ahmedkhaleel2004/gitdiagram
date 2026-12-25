/** GitHub's answer to a query of `r0`, `r1`... repositories. */
export interface GitHubAnswer<Repository> {
  data: Record<string, Repository | null>;
  errors?: Array<{ type?: string; path?: unknown[] }>;
}

const MAX_TRIES = 9;

/**
 * One query to GitHub's GraphQL API, for the one-off back-fills. Asks again
 * when GitHub is down or says to slow down, which it does with a 403, a 429
 * or a 200 that carries errors and no data.
 */
export async function askGitHub<Repository>(
  token: string,
  query: string,
): Promise<GitHubAnswer<Repository>> {
  for (let attempt = 1; ; attempt += 1) {
    let response: Response;
    let text: string;
    try {
      response = await fetch("https://api.github.com/graphql", {
        signal: AbortSignal.timeout(30_000),
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "user-agent": "gitdiagram-backfill",
        },
        body: JSON.stringify({ query }),
      });
      text = await response.text();
    } catch (error) {
      if (attempt === MAX_TRIES) throw error;
      console.log(`GitHub request failed (${String(error)}); retrying`);
      await sleep(attempt * 5000);
      continue;
    }
    if (response.ok) {
      const body = JSON.parse(text) as Partial<GitHubAnswer<Repository>>;
      if (body.data) return { ...body, data: body.data };
    }
    const { status, headers } = response;
    if (
      attempt === MAX_TRIES ||
      !(response.ok || status === 403 || status === 429 || status >= 500)
    )
      throw new Error(`GitHub GraphQL ${status}: ${text}`);
    const reset = Number(headers.get("x-ratelimit-reset"));
    const retryAfter = Number(headers.get("retry-after"));
    const wait =
      headers.get("x-ratelimit-remaining") === "0" && reset
        ? Math.max(1000, reset * 1000 - Date.now() + 1000)
        : retryAfter > 0
          ? retryAfter * 1000
          : attempt * 30_000;
    console.log(
      `GitHub ${status}; waiting ${Math.round(wait / 1000)} s: ${text.slice(0, 200)}`,
    );
    await sleep(wait);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
