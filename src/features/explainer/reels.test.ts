import { describe, expect, it } from "vitest";
import type { VideoCard } from "./catalog-types";
import {
  cardOf,
  isAliasOf,
  newCards,
  openingOrder,
  parseReelParam,
  REELS_DRAW_MS,
  reelsRound,
  reelPath,
  shuffled,
} from "./reels";
import type { VideoArtifact } from "./types";

const card = (owner: string, repo: string): VideoCard => ({
  owner,
  repo,
  title: `${repo} explained`,
  opening: "",
  durationSeconds: 60,
  stars: 10,
  language: "TypeScript",
  createdAt: "2026-09-25T00:00:00.000Z",
});

describe("reels", () => {
  it("links a reel by its repository and reads that link back", () => {
    const path = reelPath({ owner: "tldraw", repo: "tldraw" });
    expect(path).toBe("/reels?v=tldraw%2Ftldraw");
    const value = new URL(path, "https://gitdiagram.com").searchParams.get("v");
    expect(parseReelParam(value)).toEqual({ owner: "tldraw", repo: "tldraw" });
  });

  it("ignores links that do not name a repository", () => {
    for (const value of [
      null,
      "",
      "tldraw",
      "a/b/c",
      "../x",
      "a/..",
      "-a/b",
      "a/<b>",
    ])
      expect(parseReelParam(value)).toBeNull();
  });

  it("adds only cards the feed does not have, whatever their case", () => {
    const feed = [card("acme", "demo")];
    const more = [
      card("ACME", "Demo"),
      card("acme", "other"),
      card("acme", "other"),
    ];
    expect(newCards(feed, more).map((c) => c.repo)).toEqual(["other"]);
  });

  it("shuffles without losing or repeating a card", () => {
    const cards = Array.from({ length: 20 }, (_, i) => card("o", `r${i}`));
    const order = shuffled(cards, () => 0.3);
    expect(order).not.toEqual(cards);
    expect([...order].sort((a, b) => a.repo.localeCompare(b.repo))).toEqual(
      [...cards].sort((a, b) => a.repo.localeCompare(b.repo)),
    );
    expect(cards[0]!.repo).toBe("r0");
  });

  it("makes a card from a video opened by link", () => {
    const video = {
      createdAt: "2026-09-25T00:00:00.000Z",
      meta: { owner: "acme", repo: "demo", stars: 42, language: "Go" },
      plan: { title: "Demo, explained", beats: [{ narration: "It runs." }] },
      timing: { DURATION: 57.4 },
    } as unknown as VideoArtifact;
    expect(cardOf(video)).toMatchObject({
      owner: "acme",
      repo: "demo",
      title: "Demo, explained",
      opening: "It runs.",
      durationSeconds: 57,
      stars: 42,
    });
  });

  it("treats a repository's old and new names as one video", () => {
    const current = { ...card("react", "react"), stars: 250_828 };
    const old = { ...card("facebook", "react"), stars: 250_741 };
    expect(isAliasOf(current, old)).toBe(true);
    // A fork under the same name, with its own film, is another video.
    const fork = { ...card("acme", "react"), title: "A fork", stars: 3 };
    expect(isAliasOf(current, fork)).toBe(false);
    expect(newCards([current], [old]).map((c) => c.owner)).toEqual([]);
  });

  it("opens on a fresh draw each turn, well-known first, piracy tools out", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z");
    const made = (daysAgo: number) =>
      new Date(now - daysAgo * 86_400_000).toISOString();
    const known = Array.from({ length: 40 }, (_, index) => ({
      ...card(`owner${index}`, `project${index}`),
      stars: 50_000 + index * 5_000,
      createdAt: made(60),
    }));
    const cards = [
      { ...card("massgravel", "microsoft-activation-scripts"), stars: 900_000 },
      { ...card("acme", "malware-source-code"), stars: 800_000 },
      { ...card("sindresorhus", "awesome"), stars: 400_000, language: "" },
      { ...card("react", "react"), stars: 250_828 },
      { ...card("facebook", "react"), stars: 250_741 },
      { ...card("tiny", "toy"), stars: 12, createdAt: made(0) },
      ...known,
    ];
    const name = (c: VideoCard) => `${c.owner}/${c.repo}`;
    const order = (round: number) => openingOrder(cards, round, now).map(name);

    // Every card once (one per renamed repository), tools at the end.
    const first = order(100);
    expect(first).toHaveLength(cards.length - 1);
    expect(first).not.toContain("facebook/react");
    expect(first.slice(-2).sort()).toEqual([
      "acme/malware-source-code",
      "massgravel/microsoft-activation-scripts",
    ]);
    // The same turn, the same order; over a day of turns, many openers,
    // never a list or a toy.
    expect(order(100)).toEqual(first);
    const openers = new Set(
      Array.from({ length: 96 }, (_, round) => order(round)[0]),
    );
    expect(openers.size).toBeGreaterThan(10);
    expect(openers).not.toContain("sindresorhus/awesome");
    expect(openers).not.toContain("tiny/toy");
  });

  it("turns every fifteen minutes", () => {
    const start = reelsRound(Date.parse("2026-12-09T12:00:00.000Z"));
    expect(reelsRound(Date.parse("2026-12-09T12:14:59.000Z"))).toBe(start);
    expect(reelsRound(Date.parse("2026-12-09T12:15:00.000Z"))).toBe(start + 1);
    expect(REELS_DRAW_MS).toBe(15 * 60 * 1000);
  });
});
