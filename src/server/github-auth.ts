import { sharedRead } from "~/server/shared-read";
import { signedJwt } from "~/server/signed-jwt";
import { readEnv, readRequiredEnv } from "~/server/storage/config";

const GITHUB_APP_JWT_LIFETIME_SECONDS = 9 * 60;
const GITHUB_APP_TOKEN_REFRESH_BUFFER_MS = 60_000;
const GITHUB_APP_TOKEN_TIMEOUT_MS = 10_000;

interface InstallationTokenResponse {
  token?: string;
  expires_at?: string;
}

let cachedInstallationToken: {
  token: string;
  expiresAtMs: number;
} | null = null;
// Starts at a random place on first use (Workers allow no random values at
// module scope): most isolates live for a few requests, so a fixed start
// would send nearly every read to the first credential.
let nextServerCredentialIndex = -1;
// Server credentials GitHub has throttled, until the moment GitHub gave for
// the limit to reset. Per isolate: another isolate learns it from its own
// first refused call, then retries on a different credential.
const exhaustedUntil = new Map<string, number>();
const APP_CREDENTIAL = "app";
const DEFAULT_THROTTLE_MS = 60_000;
const MAX_THROTTLE_MS = 60 * 60_000;

/** Only asked for the App credential, which is in the pool once it is set up. */
function createGitHubAppJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signedJwt(
    {
      iat: now - 60,
      exp: now + GITHUB_APP_JWT_LIFETIME_SECONDS,
      iss: readEnv("GITHUB_APP_ID") ?? readRequiredEnv("GITHUB_CLIENT_ID"),
    },
    readRequiredEnv("GITHUB_PRIVATE_KEY"),
  );
}

function hasGitHubAppAuth() {
  return Boolean(
    readEnv("GITHUB_PRIVATE_KEY") &&
    (readEnv("GITHUB_APP_ID") || readEnv("GITHUB_CLIENT_ID")) &&
    readEnv("GITHUB_INSTALLATION_ID"),
  );
}

export function readGitHubPatPool() {
  const tokenPool = (process.env.GITHUB_PATS ?? "")
    .split(/[,\n]/u)
    .map((token) => token.trim())
    .filter(Boolean);

  const singleToken = readEnv("GITHUB_PAT");
  if (singleToken) {
    tokenPool.push(singleToken);
  }

  return Array.from(new Set(tokenPool));
}

/**
 * The server's own credentials, in order: the GitHub App installation, then
 * each personal access token. Every one has its own hourly limit, so reads
 * are spread over all of them and skip the ones GitHub has throttled.
 */
function serverCredentials(allowGitHubAppAuth: boolean): string[] {
  const pool = readGitHubPatPool();
  return allowGitHubAppAuth && hasGitHubAppAuth()
    ? [APP_CREDENTIAL, ...pool]
    : pool;
}

function takeNextServerCredential(allowGitHubAppAuth: boolean): string | null {
  const credentials = serverCredentials(allowGitHubAppAuth);
  if (!credentials.length) return null;
  if (nextServerCredentialIndex < 0)
    nextServerCredentialIndex = Math.floor(Math.random() * credentials.length);
  const now = Date.now();
  for (let step = 0; step < credentials.length; step++) {
    const credential =
      credentials[(nextServerCredentialIndex + step) % credentials.length]!;
    const until = exhaustedUntil.get(credential);
    if (until !== undefined && until > now) continue;
    exhaustedUntil.delete(credential);
    nextServerCredentialIndex =
      (nextServerCredentialIndex + step + 1) % credentials.length;
    return credential;
  }
  // Every credential is throttled: use the one that frees up first, so the
  // request fails (or succeeds) exactly as it would have with one credential.
  return credentials.reduce((best, credential) =>
    (exhaustedUntil.get(credential) ?? 0) < (exhaustedUntil.get(best) ?? 0)
      ? credential
      : best,
  );
}

function credentialForAuthorization(authorization: string | null) {
  const token = authorization?.replace(/^Bearer\s+/iu, "");
  if (!token) return null;
  if (cachedInstallationToken?.token === token) return APP_CREDENTIAL;
  return readGitHubPatPool().includes(token) ? token : null;
}

/**
 * Record GitHub's rate-limit answer for a request made with a server
 * credential. A spent or refused credential is skipped until GitHub's reset
 * time. Visitor tokens are not tracked.
 */
export function noteGitHubRateLimit(
  requestHeaders: HeadersInit,
  response: Response,
) {
  const credential = credentialForAuthorization(
    new Headers(requestHeaders).get("Authorization"),
  );
  if (!credential) return;
  const remaining = response.headers.get("x-ratelimit-remaining");
  const retryAfter = response.headers.get("retry-after");
  const refused =
    (response.status === 403 || response.status === 429) &&
    (remaining === "0" || retryAfter !== null);
  if (remaining !== "0" && !refused) return;
  const now = Date.now();
  const resetSeconds = Number(response.headers.get("x-ratelimit-reset"));
  const retryAfterSeconds = Number(retryAfter);
  let until = now + DEFAULT_THROTTLE_MS;
  if (retryAfter !== null && Number.isFinite(retryAfterSeconds)) {
    until = now + retryAfterSeconds * 1000;
  } else if (Number.isFinite(resetSeconds) && resetSeconds > 0) {
    until = resetSeconds * 1000;
  }
  exhaustedUntil.set(
    credential,
    Math.min(Math.max(until, now + 1000), now + MAX_THROTTLE_MS),
  );
}

/** Whether a server credential GitHub has not throttled is left to try. */
export function hasUnthrottledGitHubCredential(
  allowGitHubAppAuth = true,
): boolean {
  const now = Date.now();
  return serverCredentials(allowGitHubAppAuth).some(
    (credential) => (exhaustedUntil.get(credential) ?? 0) <= now,
  );
}

async function requestGitHubAppInstallationToken() {
  const installationId = readRequiredEnv("GITHUB_INSTALLATION_ID");
  const timeoutSignal = AbortSignal.timeout(GITHUB_APP_TOKEN_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(
      `https://api.github.com/app/installations/${installationId}/access_tokens`,
      {
        method: "POST",
        headers: githubApiHeaders(createGitHubAppJwt()),
        cache: "no-store",
        signal: timeoutSignal,
      },
    );
  } catch (error) {
    if (timeoutSignal.aborted) {
      throw new Error("GitHub App token request timed out. Please retry.");
    }
    throw error;
  }

  if (!response.ok) {
    // GitHub's error body describes the app's own credential, and this message
    // can reach the client and the persisted audit through the generation
    // error path. Keep the body in the server log only (mirrors github.ts).
    console.error(
      JSON.stringify({
        event: "github_auth.installation_token_failed",
        status: response.status,
        body: (await response.text()).slice(0, 500),
      }),
    );
    throw new Error(
      `Failed to create GitHub App installation token (${response.status}). Please retry.`,
    );
  }

  const payload = (await response.json()) as InstallationTokenResponse;
  if (!payload.token) {
    throw new Error(
      "GitHub App installation token response did not include a token.",
    );
  }

  cachedInstallationToken = {
    token: payload.token,
    expiresAtMs: payload.expires_at
      ? Date.parse(payload.expires_at)
      : Date.now() + 55 * 60_000,
  };

  return cachedInstallationToken.token;
}

const sharedInstallationTokenRequest = sharedRead(
  requestGitHubAppInstallationToken,
);

function hasFreshInstallationToken(): boolean {
  return (
    cachedInstallationToken !== null &&
    cachedInstallationToken.expiresAtMs - Date.now() >
      GITHUB_APP_TOKEN_REFRESH_BUFFER_MS
  );
}

async function getGitHubAppInstallationToken() {
  return hasFreshInstallationToken()
    ? cachedInstallationToken!.token
    : sharedInstallationTokenRequest();
}

/**
 * An instance that holds no App token yet has to ask GitHub for one first: a
 * round trip a visitor waits through. While it does, a personal access token
 * GitHub has not throttled takes this read; the App's turn comes with the next.
 */
function readyInsteadOfAppToken(): string | null {
  if (hasFreshInstallationToken()) return null;
  const now = Date.now();
  const ready = readGitHubPatPool().find(
    (token) => (exhaustedUntil.get(token) ?? 0) <= now,
  );
  if (!ready) return null;
  sharedInstallationTokenRequest().catch((error: unknown) => {
    // The next read that needs it asks again, and reports it then.
    console.warn(
      JSON.stringify({
        event: "github_auth.installation_token_not_ready",
        error: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  });
  return ready;
}

export function githubApiHeaders(token?: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function getGitHubApiHeaders(options?: {
  githubPat?: string;
  allowGitHubAppAuth?: boolean;
}) {
  const githubPat = options?.githubPat?.trim();
  const allowGitHubAppAuth = options?.allowGitHubAppAuth ?? true;
  const credential = githubPat
    ? null
    : takeNextServerCredential(allowGitHubAppAuth);
  const token =
    githubPat ||
    (credential === APP_CREDENTIAL
      ? (readyInsteadOfAppToken() ?? (await getGitHubAppInstallationToken()))
      : credential);

  return githubApiHeaders(token ?? undefined);
}
