import { describe, expect, it } from "bun:test";

import { describeEvent, eventTopic, movesCounters } from "./events";
import { since, tally } from "../../../src/features/admin/format";

const event = (kind: string, details: Record<string, unknown> = {}) => ({
  id: 1,
  at: 0,
  kind,
  ...details,
});

describe("the live feed's words", () => {
  it("describes generations with where, how long and what they cost", () => {
    expect(
      describeEvent(
        event("diagram.started", {
          city: "Paris",
          region: "IDF",
          country: "FR",
          ownKey: true,
        }),
      ),
    ).toMatchObject({
      title: "Diagram started",
      detail: "🇫🇷 Paris, IDF, FR · own key",
    });
    expect(
      describeEvent(
        event("diagram.finished", {
          outcome: "complete",
          ms: 12_345,
          costUsd: 0.0123,
        }),
      ),
    ).toMatchObject({ title: "Diagram made", detail: "12.3s · $0.012" });
    expect(
      describeEvent(
        event("render.finished", { outcome: "error", format: "vertical" }),
      ),
    ).toMatchObject({ title: "MP4 failed", detail: "vertical" });
  });

  it("says why a video was held back", () => {
    expect(
      describeEvent(event("video.gated", { reason: "person", step: "start" }))
        .detail,
    ).toBe("They already made today's video · after pressing Make the video");
  });

  it("reports a reset as how many had been used today", () => {
    expect(
      describeEvent(event("limits.reset", { target: "renders", cleared: 4 }))
        .detail,
    ).toBe("Today's MP4s started over. 4 were used today before the reset.");
  });

  it("says what an agent asked the MCP server for", () => {
    expect(
      describeEvent(
        event("mcp.call", {
          tool: "get_repository_diagram",
          outcome: "missing",
          client: "claude-code",
          country: "CA",
          region: "ON",
          city: "Toronto",
        }),
      ),
    ).toMatchObject({
      title: "MCP call",
      detail:
        "Read a diagram · nothing stored · claude-code · 🇨🇦 Toronto, ON, CA",
    });
    expect(
      describeEvent(
        event("mcp.call", {
          tool: "find_repository_diagrams",
          outcome: "limited",
        }),
      ),
    ).toMatchObject({
      tone: "bad",
      detail: "Searched diagrams · rate limited",
    });
  });

  it("falls back to the kind for events it does not know", () => {
    expect(describeEvent(event("new.kind", { note: "hi" }))).toEqual({
      title: "new.kind",
      tone: "",
      detail: "hi",
    });
  });

  it("re-reads counters only for events that move them", () => {
    expect(movesCounters("video.finished")).toBe(true);
    expect(movesCounters("diagram.finished")).toBe(true);
    expect(movesCounters("limits.reset")).toBe(true);
    expect(movesCounters("video.started")).toBe(true);
    expect(movesCounters("render.started")).toBe(true);
    expect(movesCounters("mcp.call")).toBe(true);
    expect(movesCounters("diagram.started")).toBe(false);
    expect(movesCounters("admin.signed_in")).toBe(false);
    // Nothing counted, or already re-read by the change itself.
    expect(movesCounters("video.gated")).toBe(false);
    expect(movesCounters("control.changed")).toBe(false);
  });

  it("marks a wrong API token apart from a wrong sign-in", () => {
    expect(
      describeEvent(event("admin.sign_in_failed", { via: "bearer" })).detail,
    ).toBe("API token");
    expect(describeEvent(event("admin.sign_in_failed")).detail).toBe("");
  });

  it("sorts events into the diagram and video filters", () => {
    expect(eventTopic("diagram.started")).toBe("diagrams");
    expect(eventTopic("diagram.finished")).toBe("diagrams");
    expect(eventTopic("video.gated")).toBe("videos");
    expect(eventTopic("render.finished")).toBe("videos");
    expect(eventTopic("limits.reset")).toBe("videos");
    expect(eventTopic("control.changed")).toBeNull();
    expect(eventTopic("admin.signed_in")).toBeNull();
  });
});

describe("formatting", () => {
  it("counts time since", () => {
    expect(since(0, 42_000)).toBe("42s");
    expect(since(0, 303_000)).toBe("5m 3s");
    expect(since(0, 8_040_000)).toBe("2h 14m");
    expect(since(10_000, 0)).toBe("0s");
  });

  it("tallies the largest first and folds the rest into Other", () => {
    expect(tally(["a", "b", "a", "c", "a", "b"], (x) => x, 2)).toEqual([
      ["a", 3],
      ["b", 2],
      ["Other", 1],
    ]);
  });
});
