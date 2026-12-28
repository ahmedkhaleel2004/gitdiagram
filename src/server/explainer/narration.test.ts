import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { speak, voicePausedUntil, VoiceUnavailableError } = vi.hoisted(() => ({
  speak: vi.fn(),
  voicePausedUntil: vi.fn(),
  VoiceUnavailableError: class extends Error {},
}));
const { isPausedForClaudeCredit } = vi.hoisted(() => ({
  isPausedForClaudeCredit: vi.fn(async () => false),
}));
vi.mock("./claude-credit-pause", () => ({ isPausedForClaudeCredit }));
vi.mock("./voice", () => ({ speak, voicePausedUntil, VoiceUnavailableError }));

import { isVideoCreditLeft, narrateBeats } from "./narration";

/**
 * A fake take: every character lasts 0.05 s, so offsets map straight to time.
 * `said` is what the take holds (blank where the voice skipped a word).
 */
function takeFor(text: string, said = text, seconds = text.length * 0.05) {
  return {
    audio: Buffer.from("mp3"),
    voice: "google/gemini-3.8-flash-tts:Charon",
    seconds,
    costUsd: 0.03,
    words: [...said.matchAll(/\S+/g)].map((match) => ({
      from: match.index,
      to: match.index + match[0].length,
      start: match.index * 0.05,
      end: (match.index + match[0].length) * 0.05,
    })),
  };
}

describe("narrateBeats", () => {
  beforeEach(() => {
    speak.mockImplementation(async (text: string) => takeFor(text));
  });

  afterEach(() => {
    speak.mockReset();
  });

  it("records the whole script as one take and splits it back into beats", async () => {
    const narration = await narrateBeats([
      { scene: "a", narration: "You open a repo," },
      { scene: "a", narration: "and get lost" },
      { scene: "b", narration: "So it draws a map." },
    ]);

    expect(speak).toHaveBeenCalledTimes(1);
    const text = speak.mock.calls[0]![0] as string;
    // An unpunctuated scene ends on a full stop and the next starts a paragraph.
    expect(text).toBe("You open a repo, and get lost.\n\nSo it draws a map.");

    expect(narration.clips).toHaveLength(1);
    expect(narration.voice).toBe("google/gemini-3.8-flash-tts:Charon");
    expect(narration.costUsd).toBe(0.03);
    expect(narration.voices).toEqual([{ start: 0.4 }]);
    expect(
      narration.timing.beats.map((beat) => beat.words.map((w) => w.w)),
    ).toEqual([
      ["you", "open", "a", "repo"],
      ["and", "get", "lost"],
      ["so", "it", "draws", "a", "map"],
    ]);
    const [first, second, third] = narration.timing.beats;
    // "You" starts the take, after the lead-in.
    expect(first!.start).toBeCloseTo(0.4);
    expect(second!.start).toBeGreaterThan(first!.end);
    expect(third!.start).toBeGreaterThan(second!.end);
    expect(narration.timing.SPEECH_END).toBeCloseTo(0.4 + text.length * 0.05);
  });

  it("carries a sentence across a scene cut without adding a breath", async () => {
    const narration = await narrateBeats([
      { scene: "a", narration: "When you change a line," },
      { scene: "b", narration: "the preview updates." },
      { scene: "c", narration: "You keep typing," },
    ]);
    const text =
      "When you change a line, the preview updates.\n\nYou keep typing.";
    expect(speak.mock.calls[0]![0]).toBe(text);
    expect(narration.timing.beats[1]!.words.map((word) => word.w)).toEqual([
      "the",
      "preview",
      "updates",
    ]);
    expect(narration.timing.beats[1]!.start).toBeCloseTo(
      0.4 + text.indexOf("the") * 0.05,
    );
  });

  it.each([";", ":", " —"])(
    "keeps a scene cut after %s mid-sentence",
    async (mark) => {
      await narrateBeats([
        { scene: "a", narration: `There's a catch${mark}` },
        { scene: "b", narration: "the file is empty." },
      ]);
      expect(speak.mock.calls[0]![0]).toBe(
        `There's a catch${mark} the file is empty.`,
      );
    },
  );

  it("keeps words in their beat after an emoji", async () => {
    const narration = await narrateBeats([
      { scene: "a", narration: "Rocket 🚀" },
      { scene: "a", narration: "then more" },
      { scene: "b", narration: "Next scene" },
    ]);
    const beats = narration.timing.beats.map((beat) =>
      beat.words.map((w) => w.w).filter(Boolean),
    );
    expect(beats).toEqual([["rocket"], ["then", "more"], ["next", "scene"]]);
  });

  it("holds a beat with no aligned words where the one before ended", async () => {
    // The voice skipped the middle beat: it has no words in the take.
    speak.mockImplementation(async (text: string) =>
      takeFor(text, text.replace("and so", "      ")),
    );
    const narration = await narrateBeats([
      { scene: "a", narration: "Hello there" },
      { scene: "a", narration: "and so" },
      { scene: "a", narration: "goodbye" },
    ]);
    const [first, second] = narration.timing.beats;
    expect(second!.words).toEqual([]);
    expect(second!.start).toBe(first!.end);
    expect(second!.end).toBe(first!.end);
  });

  it("runs the film past the take's real end", async () => {
    // The take runs 30 s, though the last word heard ends much sooner.
    speak.mockImplementation(async (text: string) => takeFor(text, text, 30));
    const narration = await narrateBeats([
      { scene: "a", narration: "Short and sweet." },
    ]);
    expect(narration.timing.SPEECH_END).toBeLessThan(2);
    expect(narration.timing.DURATION).toBeCloseTo(0.4 + 30 + 3.6);
  });

  it("passes on an empty voice balance as it is", async () => {
    const error = new VoiceUnavailableError("The voice balance has run out.");
    speak.mockRejectedValueOnce(error);
    await expect(
      narrateBeats([{ scene: "a", narration: "Hello." }]),
    ).rejects.toBe(error);
  });
});

describe("isVideoCreditLeft", () => {
  afterEach(() => voicePausedUntil.mockReset());

  it("holds new videos back while the voice quota is used up", async () => {
    voicePausedUntil.mockResolvedValueOnce(Date.now() + 60_000);
    expect(await isVideoCreditLeft()).toBe(false);
    voicePausedUntil.mockResolvedValueOnce(null);
    expect(await isVideoCreditLeft()).toBe(true);
  });

  it("holds new videos back while the Claude credit is out", async () => {
    voicePausedUntil.mockResolvedValue(null);
    isPausedForClaudeCredit.mockResolvedValueOnce(true);
    expect(await isVideoCreditLeft()).toBe(false);
  });
});
