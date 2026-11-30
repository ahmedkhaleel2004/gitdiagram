// One socket to the presence worker, held all the time, so the page opens
// with the people, jobs and feed already there. Its token comes with every
// read of the admin state and lasts five minutes; a fresh one is handed over
// on the open socket ("t:<token>") before the held one runs out.

import {
  ADMIN_PROTOCOL,
  PING_MS,
  tokenExpiry,
} from "../../../src/features/admin/presence-protocol";
import type { PresenceMessage } from "../../../src/features/admin/types";
import {
  EMPTY_SITE,
  isTokenFresh,
  type LiveSite,
  reconnectDelay,
  reduceSite,
} from "../../../src/features/admin/live-link";

const RENEW_BEFORE_MS = 2 * 60_000;

export type LinkStatus = "connecting" | "live" | "offline";

export class LiveLink {
  site: LiveSite = EMPTY_SITE;
  status: LinkStatus = "connecting";
  latency: number | null = null;

  private presence: { url: string; token: string } | null = null;
  private socket: WebSocket | null = null;
  private sentToken: string | null = null;
  private failures = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pingSentAt: number | null = null;

  constructor(
    private readonly onChange: (message: PresenceMessage | null) => void,
    /** Asks for the admin state again, which brings a fresh token. */
    private readonly needToken: () => void,
  ) {
    setInterval(() => this.tick(), PING_MS).unref();
  }

  /** The latest presence address and token, from a read of the admin state. */
  setPresence(presence: { url: string; token: string } | null): void {
    this.presence = presence;
    if (!presence) {
      this.setStatus("offline");
      return;
    }
    const ws = this.socket;
    if (ws?.readyState === WebSocket.OPEN) {
      const left = (tokenExpiry(this.sentToken ?? "") ?? 0) - Date.now();
      if (presence.token !== this.sentToken && left < RENEW_BEFORE_MS) {
        ws.send(`t:${presence.token}`);
        this.sentToken = presence.token;
      }
    } else if (!ws && !this.retry) this.connect();
  }

  private connect(): void {
    const presence = this.presence;
    if (!presence) return;
    if (!isTokenFresh(presence.token, Date.now())) {
      this.needToken();
      return;
    }
    this.setStatus("connecting");
    const ws = new WebSocket(`${presence.url}/admin`, [
      ADMIN_PROTOCOL,
      presence.token,
    ]);
    this.socket = ws;
    this.sentToken = presence.token;
    ws.onopen = () => {
      this.failures = 0;
      this.setStatus("live");
    };
    ws.onmessage = (event) => {
      const data = String(event.data);
      if (data === "pong") {
        if (this.pingSentAt !== null)
          this.latency = Math.round(performance.now() - this.pingSentAt);
        this.pingSentAt = null;
        return;
      }
      let message: PresenceMessage;
      try {
        message = JSON.parse(data) as PresenceMessage;
      } catch {
        return;
      }
      this.site = reduceSite(this.site, { message, at: Date.now() });
      this.onChange(message);
    };
    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.pingSentAt = null;
      this.setStatus(this.failures > 0 ? "offline" : "connecting");
      // 4001: the token ran out. Any close may be the token, so a fresh one
      // is asked for before the next try.
      if (
        event.code === 4001 ||
        !isTokenFresh(this.sentToken ?? "", Date.now())
      )
        this.needToken();
      const delay = reconnectDelay(this.failures++);
      this.retry = setTimeout(() => {
        this.retry = null;
        this.connect();
      }, delay);
    };
  }

  private tick(): void {
    const ws = this.socket;
    if (ws?.readyState !== WebSocket.OPEN) return;
    const left = (tokenExpiry(this.sentToken ?? "") ?? Infinity) - Date.now();
    if (left < RENEW_BEFORE_MS) this.needToken();
    if (this.pingSentAt !== null) {
      // No answer to the last ping in 15 seconds: the socket is dead.
      ws.close();
      return;
    }
    this.pingSentAt = performance.now();
    ws.send("ping");
  }

  private setStatus(status: LinkStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.onChange(null);
  }
}
