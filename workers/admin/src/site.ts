// Talks to gitdiagram.com's admin API as the operator. It signs in with the
// operator token (VIDEO_ADMIN_TOKEN) the way a browser would, keeps the
// session cookie in memory, and signs in again when the site says the
// session ended (a deploy never ends one; "sign out everywhere" does).
//
// The admin routes only take changes from their own origin, so the calls
// carry gitdiagram.com as their Origin: this server holds a real operator
// session, which is what that check stands in for in a browser.

import type { AdminState } from "../../../src/features/admin/types";

const TIMEOUT_MS = 15_000;

export class SiteError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class Site {
  private cookie: string | null = null;
  private signingIn: Promise<void> | null = null;

  constructor(
    readonly origin: string,
    private readonly token: () => string,
  ) {}

  private async signIn(): Promise<void> {
    const response = await fetch(`${this.origin}/api/admin/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: this.origin },
      body: JSON.stringify({ token: this.token() }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok)
      throw new SiteError(await errorOf(response), response.status);
    const value = response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0]!)
      .find((pair) => /^(__Host-)?gd_admin=/.test(pair));
    if (!value)
      throw new SiteError("Signed in, but no session came back.", 502);
    this.cookie = value;
  }

  private ensureSession(): Promise<void> {
    if (this.cookie) return Promise.resolve();
    this.signingIn ??= this.signIn().finally(() => {
      this.signingIn = null;
    });
    return this.signingIn;
  }

  /** One admin API call; signs in first, and once more on a 401. */
  async call(path: string, init: RequestInit = {}): Promise<Response> {
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.ensureSession();
      const sent = this.cookie;
      const response = await fetch(`${this.origin}${path}`, {
        ...init,
        headers: {
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...(init.headers as Record<string, string> | undefined),
          Cookie: sent!,
          Origin: this.origin,
        },
        redirect: "manual",
        signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status !== 401 || attempt === 1) return response;
      if (this.cookie === sent) this.cookie = null;
    }
    throw new SiteError("Could not stay signed in.", 401);
  }

  async json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.call(path, init);
    if (!response.ok)
      throw new SiteError(await errorOf(response), response.status);
    return (await response.json()) as T;
  }

  state(): Promise<AdminState> {
    return this.json<AdminState>("/api/admin/state");
  }

  /** Forwards a change and answers with the site's own status and body. */
  async forward(
    path: string,
    body: unknown,
    method = "POST",
  ): Promise<Response> {
    const response = await this.call(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return new Response(await response.text(), {
      status: response.status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }
}

async function errorOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return body?.error ?? `gitdiagram.com answered ${response.status}.`;
}
