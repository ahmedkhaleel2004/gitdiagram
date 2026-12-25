// Shapes shared by the operator dashboard (workers/admin) and its API routes.

export type VideoAudience = "priority" | "desktop" | "everyone";

/** Which places count as priority (see features/admin/priority-places.ts). */
export type PriorityPlaces = "cities" | "countries";

/** How limited making videos is in the limited countries (features/admin/limited-countries.ts). */
export type LimitedCountryAccess = "blocked" | "some" | "open";

export interface LiveControls {
  videoAudience: VideoAudience;
  priorityPlaces: PriorityPlaces;
  limitedCountryAccess: LimitedCountryAccess;
  /** Percent of connections let in each day under "some"; null for the default. */
  limitedCountryShare: number | null;
  videosPaused: boolean;
  /** Sell videos to anyone the rules above hold back (see server/explainer/payments.ts). */
  paidVideos: boolean;
  videoDailyLimit: number | null;
  videoPersonDailyLimit: number | null;
  /** Videos a day for someone in a priority place. */
  videoPriorityPersonDailyLimit: number | null;
  videoNetworkDailyLimit: number | null;
  /** Draw new diagrams only while OpenAI's free daily tokens last. */
  freeDiagramsOnly: boolean;
  /** Draw new diagrams on Sarvam once OpenAI's free daily tokens are used. */
  sarvamDiagrams: boolean;
  /** Make a new video's landscape MP4 before anyone presses Download. */
  mp4sAhead: boolean;
}

interface DailyBudget {
  used: number;
  limit: number;
  personLimit: number;
  networkLimit: number;
}

interface VideoBudget extends DailyBudget {
  priorityPersonLimit: number;
  /** The deployment's limits, in force wherever no live override is set. */
  defaults?: {
    daily: number;
    person: number;
    priorityPerson: number;
    network: number;
  };
}

/** Claude API credit: the balance last entered from the Console, and spend since. */
export interface ClaudeCredit {
  setUsd: number | null;
  setAt: number | null;
  spentUsd: number;
}

export interface AdminState {
  now: number;
  controls: LiveControls;
  /**
   * Redis could not be read just now: `controls` are the last ones this
   * server read, or the defaults if it never read any.
   */
  controlsUnreadable: boolean;
  video: {
    videos: VideoBudget;
    renders: DailyBudget;
  } | null;
  /**
   * How the video pipeline did on Cloudflare over the last two UTC days
   * (today included): runs started, completed, failed and lost (their server
   * was killed). Null when Redis could not be read.
   */
  videoHealth?: Record<
    "generate" | "render",
    {
      started: number;
      complete: number;
      error: number;
      lost: number;
      stopped: number;
    }
  > | null;
  /** When new videos can be voiced again (ms); null when they can now or unknown. */
  voicePausedUntil: number | null;
  /** Remaining Vertex narration budget in USD, or null if unset or unreadable. */
  voiceCreditUsd: number | null;
  voiceEndsAt?: number | null;
  /**
   * "no-key" without ANTHROPIC_ADMIN_KEY; "unreadable" when the balance or a
   * spend report failed or was too slow this time.
   */
  claudeCredit: ClaudeCredit | "no-key" | "unreadable";
  diagramQuota: {
    enabled: boolean;
    usedTokens: number;
    reservedTokens: number;
    limitTokens: number;
  } | null;
  /**
   * Agents' calls to the MCP server (/mcp): today and the last 7 UTC days
   * (today included), and the 7 days' sessions by client name, most first.
   * Null when Redis could not be read.
   */
  mcp: {
    today: number;
    week: number;
    clients: Array<[string, number]>;
  } | null;
  /** Where the dashboard opens its live socket, with a short-lived token. */
  presence: { url: string; token: string } | null;
  deployment: { commit: string | null };
}

/**
 * One open tab, as the presence worker reports it. The worker
 * (workers/presence) imports this type too, so both sides agree on it.
 */
export interface LiveVisitor {
  id: string;
  /**
   * The browser: one id shared by all of a person's tabs, so the dashboard
   * can count people, not tabs.
   */
  b: string;
  /** Current path. */
  p: string;
  /** Tab visible (1) or in the background (0). */
  v: 0 | 1;
  /**
   * When the tab went to the background (ms); 0 while in view, and for a tab
   * that opened in the background (nobody has looked at it yet).
   */
  h: number;
  /** Time zones: the browser's own setting, and where its IP address is. */
  z: string;
  iz: string;
  /** Device: desktop or mobile. */
  d: "d" | "m";
  /** Country, region and city from Cloudflare's IP geolocation. */
  c: string;
  r: string;
  ct: string;
  /** The IP address's coordinates, when Cloudflare knows them. */
  la: number | null;
  lo: number | null;
  /** Referring site, host only. */
  ref: string;
  /** Connected at (ms). */
  t: number;
}

export interface LiveJob {
  id: string;
  kind: string;
  label: string;
  started: number;
}

export interface LiveFeedEvent {
  id: number;
  at: number;
  kind: string;
  repo?: string;
  [detail: string]: unknown;
}

export type PresenceMessage =
  | {
      type: "snapshot";
      /** PRESENCE_PROTOCOL of the worker; missing from older workers. */
      protocol?: number;
      now: number;
      visitors: LiveVisitor[];
      events: LiveFeedEvent[];
      jobs: LiveJob[];
      peak: { day: string; count: number; at: number };
    }
  | { type: "join"; visitor: LiveVisitor }
  | { type: "update"; id: string; p?: string; v?: 0 | 1; h?: number }
  | { type: "leave"; id: string }
  | { type: "event"; event: LiveFeedEvent }
  | { type: "jobs"; jobs: LiveJob[] }
  | { type: "peak"; peak: { day: string; count: number; at: number } };
