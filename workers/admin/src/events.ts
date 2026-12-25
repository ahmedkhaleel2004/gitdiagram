import { flag } from "../../../src/features/admin/format";
import type { LiveFeedEvent } from "../../../src/features/admin/types";

// How the dashboard's live feed reads each event the site sends
// (src/server/admin/live-events.ts), in plain words.

/** Why a visitor could not make a video. */
const HELD_BACK: Record<string, string> = {
  mobile: "On a phone or tablet",
  place: "Outside priority places",
  country: "In a limited country",
  audience: "Not in early access",
  paused: "Videos are paused",
  daily: "Today's video limit is used up",
  person: "They already made today's video",
  network: "Their connection hit its daily backstop",
  voice: "Narration unavailable",
  busy: "Too many videos were being made",
  attempts: "Their connection started too many videos this hour",
};

/** What an agent asked the MCP server (/mcp) for, and how it went. */
const MCP_TOOLS: Record<string, string> = {
  get_repository_diagram: "Read a diagram",
  find_repository_diagrams: "Searched diagrams",
  get_explainer_video: "Read a video",
};
const MCP_OUTCOMES: Record<string, string> = {
  found: "",
  missing: "nothing stored",
  invalid: "not a repository",
  limited: "rate limited",
  error: "failed",
};

const FAILED = "bad";
const DONE = "good";
// A run whose server was killed mid-way; what it reserved was given back.
const LOST = "its server stopped; limit refunded";

export interface EventLine {
  title: string;
  /** The colour the line is drawn in: good, bad, warn, video, diagram, money, note, agent, or "" for plain. */
  tone: string;
  detail: string;
}

const joined = (parts: unknown[]) => parts.filter(Boolean).join(" · ");

/** REPOSITORY_NOT_FOUND reads "repository not found". */
const errorWords = (code: unknown) =>
  typeof code === "string" ? code.toLowerCase().replaceAll("_", " ") : "";

export function describeEvent(event: LiveFeedEvent): EventLine {
  // A region only where people know the codes (US states, Canadian
  // provinces); elsewhere "Tanza, 40, PH" just says less than "Tanza, PH".
  const region =
    event.country === "US" || event.country === "CA" ? event.region : "";
  const where = [event.city, region, event.country]
    .filter((part) => typeof part === "string" && part)
    .join(", ");
  const place = where ? `${flag(String(event.country ?? ""))} ${where}` : "";
  const seconds =
    typeof event.ms === "number" ? `${(event.ms / 1000).toFixed(1)}s` : "";
  const cost =
    typeof event.costUsd === "number" ? `$${event.costUsd.toFixed(3)}` : "";
  const outcome = String(event.outcome ?? "");
  const failed = outcome === "error" || outcome === "lost";
  switch (event.kind) {
    case "diagram.started":
      return {
        title: "Diagram started",
        tone: "diagram",
        detail: joined([place, event.ownKey ? "own key" : ""]),
      };
    case "diagram.finished":
      return {
        title:
          outcome === "complete"
            ? "Diagram made"
            : outcome === "cancelled"
              ? "Diagram cancelled"
              : "Diagram failed",
        tone: failed ? FAILED : DONE,
        detail: joined([
          seconds,
          cost,
          failed ? errorWords(event.errorCode) : "",
        ]),
      };
    case "video.started":
      return {
        title: event.bought ? "Paid video started" : "Video started",
        tone: "video",
        detail: joined([place, event.operator ? "you" : ""]),
      };
    case "video.checkout":
      return {
        title: "Checkout opened",
        tone: "money",
        detail: place,
      };
    case "video.finished":
      return {
        // "lost": its server was killed mid-run (see run-journal.ts).
        title:
          outcome === "lost"
            ? "Video lost"
            : failed
              ? "Video failed"
              : "Video made",
        tone: failed ? FAILED : DONE,
        detail: joined([seconds, outcome === "lost" ? LOST : ""]),
      };
    case "video.gated":
      return {
        title: "Free video blocked",
        tone: "blocked",
        detail: joined([
          HELD_BACK[String(event.reason)] ?? String(event.reason ?? ""),
          event.step === "start" ? "after pressing Make the video" : "",
          place,
          String(event.device ?? ""),
        ]),
      };
    case "video.feedback":
      return {
        title: "Video feedback",
        tone: "note",
        detail: joined([place, String(event.note ?? "")]),
      };
    case "render.started":
      return {
        title: "MP4 started",
        tone: "video",
        detail: joined([
          String(event.format ?? ""),
          event.ahead ? "before anyone asked" : "",
        ]),
      };
    case "render.finished":
      return {
        title:
          outcome === "lost"
            ? "MP4 lost"
            : failed
              ? "MP4 failed"
              : outcome === "stopped"
                ? "MP4 made room for a visitor's"
                : "MP4 made",
        tone: failed ? FAILED : DONE,
        detail: joined([
          String(event.format ?? ""),
          seconds,
          outcome === "lost" ? LOST : "",
        ]),
      };
    case "limits.reset":
      return {
        title: "Count reset",
        tone: "",
        // `cleared`: how many the public had started today before the reset.
        detail: `Today's ${event.target === "renders" ? "MP4s" : "videos"} started over. ${String(event.cleared ?? 0)} were used today before the reset.`,
      };
    case "control.changed":
      return {
        title: "Setting changed",
        tone: "",
        detail: JSON.stringify(event.changes ?? {})
          .replace(/[{}"]/g, "")
          .replace(/,/g, ", "),
      };
    case "mcp.call":
      return {
        title: "MCP call",
        tone: outcome === "limited" || outcome === "error" ? FAILED : "agent",
        detail: joined([
          MCP_TOOLS[String(event.tool)] ?? String(event.tool ?? ""),
          MCP_OUTCOMES[outcome] ?? outcome,
          String(event.client ?? ""),
          place,
        ]),
      };
    case "admin.signed_in":
      return { title: "Operator signed in", tone: "dull", detail: place };
    case "admin.signed_out_everywhere":
      return { title: "Signed out everywhere", tone: "", detail: place };
    case "admin.sign_in_failed":
      return {
        title: "Failed sign-in",
        tone: FAILED,
        detail: joined([place, event.via === "bearer" ? "API token" : ""]),
      };
    default:
      return { title: event.kind, tone: "", detail: String(event.note ?? "") };
  }
}

/**
 * Events that move a counter the dashboard polls, so it re-reads soon. Not a
 * visitor held back (nothing was counted), nor a switch flipped (only the
 * operator does that, and the dashboard re-reads after each change).
 */
export function movesCounters(kind: string): boolean {
  return /^(video\.(started|finished)|render\.|diagram\.finished|limits\.|mcp\.)/.test(
    kind,
  );
}

/** The live feed's filters beyond "All". */
export type FeedTopic = "diagrams" | "videos";

/**
 * Which filter shows an event: diagrams, or videos with their MP4s and
 * count resets. Sign-ins and setting changes only show under "All".
 */
export function eventTopic(kind: string): FeedTopic | null {
  if (kind.startsWith("diagram.")) return "diagrams";
  if (/^(video|render|limits)\./.test(kind)) return "videos";
  return null;
}
