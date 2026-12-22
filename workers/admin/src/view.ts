// What the page draws, worked out here so the page itself stays a thin
// renderer: who is on the site, what is running, the feed, today's budgets,
// the balances and the switches. Pure, so it is tested without a socket.

import { countryName, flag, tally } from "../../../src/features/admin/format";
import { peopleHere } from "../../../src/features/admin/presence";
import { LIMITED_COUNTRY_NAMES } from "../../../src/features/admin/limited-countries";
import { isPriorityPlace } from "../../../src/features/admin/priority-places";
import type {
  AdminState,
  LiveControls,
} from "../../../src/features/admin/types";
import { describeEvent } from "./events";
import type { LiveSite } from "../../../src/features/admin/live-link";

/** Rows per list; the page shows the first few and opens the rest. */
export const TOP = 40;
export const FEED = 80;
/**
 * The site stops a diagram at 220 s. One shown longer lost its end signal
 * (its server was killed), so it is not running; the worker would keep it
 * for 15 minutes.
 */
const DIAGRAM_MAX_MS = 5 * 60_000;

export interface LiveView {
  people: number;
  looking: number;
  phones: number;
  priority: number;
  tabs: number;
  peak: { count: number; at: number } | null;
  jobs: Array<{ id: string; kind: string; label: string; started: number }>;
  pages: Array<[string, number]>;
  countries: Array<{ code: string; name: string; flag: string; count: number }>;
  from: Array<[string, number]>;
  feed: Array<{
    id: number;
    at: number;
    title: string;
    detail: string;
    tone: string;
    repo: string | null;
  }>;
}

export function liveView(
  site: LiveSite,
  places: LiveControls["priorityPlaces"],
  now: number,
): LiveView {
  const tabs = Object.values(site.visitors);
  const people = peopleHere(tabs, now);
  const byCountry = tally(people, (v) => v.c, TOP);
  return {
    people: people.length,
    looking: people.filter((v) => v.v === 1).length,
    phones: people.filter((v) => v.d === "m").length,
    priority: people.filter((v) =>
      isPriorityPlace(
        { country: v.c, region: v.r, city: v.ct, lat: v.la, lon: v.lo },
        places,
      ),
    ).length,
    tabs: tabs.length,
    peak: site.peak ? { count: site.peak.count, at: site.peak.at } : null,
    jobs: site.jobs
      .filter(
        (job) => job.kind !== "diagram" || now - job.started < DIAGRAM_MAX_MS,
      )
      .map(({ id, kind, label, started }) => ({ id, kind, label, started })),
    pages: tally(people, (v) => v.p, TOP),
    countries: byCountry.map(([code, count]) => ({
      code,
      name: code === "Other" ? "Other" : countryName(code),
      flag: code === "Other" ? "" : flag(code),
      count,
    })),
    from: tally(people, (v) => v.ref || "Direct", TOP),
    feed: site.events.slice(0, FEED).map((event) => {
      const line = describeEvent(event);
      return {
        id: event.id,
        at: event.at,
        title: line.title,
        detail: line.detail,
        tone: line.tone,
        repo: typeof event.repo === "string" ? event.repo : null,
      };
    }),
  };
}

export interface StateView {
  now: number;
  commit: string | null;
  controls: LiveControls;
  controlsUnreadable: boolean;
  videos: { used: number; limit: number } | null;
  renders: { used: number; limit: number } | null;
  /** The deployment's own limits, in force wherever no override is set. */
  defaults: {
    daily: number;
    person: number;
    priorityPerson: number;
    network: number;
  } | null;
  health: AdminState["videoHealth"] | null;
  voiceUsd: number | null;
  voiceEndsAt: number | null;
  voicePausedUntil: number | null;
  claude:
    | { leftUsd: number; setUsd: number; setAt: number; spentUsd: number }
    | { missing: "no-key" | "unreadable" | "unset" };
  diagrams: { enabled: boolean; used: number; limit: number } | null;
  agents: {
    today: number;
    week: number;
    clients: Array<[string, number]>;
  } | null;
  presence: boolean;
  limitedCountries: string;
}

export function stateView(state: AdminState): StateView {
  const credit = state.claudeCredit;
  return {
    now: state.now,
    commit: state.deployment.commit,
    controls: state.controls,
    controlsUnreadable: state.controlsUnreadable,
    videos: state.video
      ? { used: state.video.videos.used, limit: state.video.videos.limit }
      : null,
    renders: state.video
      ? { used: state.video.renders.used, limit: state.video.renders.limit }
      : null,
    defaults: state.video?.videos.defaults ?? null,
    health: state.videoHealth ?? null,
    voiceUsd: state.voiceCreditUsd,
    voiceEndsAt: state.voiceEndsAt ?? null,
    voicePausedUntil: state.voicePausedUntil,
    claude:
      typeof credit === "string"
        ? { missing: credit }
        : credit.setUsd === null || credit.setAt === null
          ? { missing: "unset" }
          : {
              leftUsd: credit.setUsd - credit.spentUsd,
              setUsd: credit.setUsd,
              setAt: credit.setAt,
              spentUsd: credit.spentUsd,
            },
    diagrams: state.diagramQuota
      ? {
          enabled: state.diagramQuota.enabled,
          used:
            state.diagramQuota.usedTokens + state.diagramQuota.reservedTokens,
          limit: state.diagramQuota.limitTokens,
        }
      : null,
    agents: state.mcp
      ? {
          today: state.mcp.today,
          week: state.mcp.week,
          clients: state.mcp.clients.slice(0, 5),
        }
      : null,
    presence: state.presence !== null,
    limitedCountries: LIMITED_COUNTRY_NAMES,
  };
}
