import {
  clip,
  plainText,
  record,
  records,
  wholeWordAccents,
  withoutStrangeAddresses,
  writtenLine,
} from "./text";

// The director's script: checked, measured and shown to the designers.

interface ScriptBeat {
  scene: string;
  /** What the voice reads, the captions show and the cues match. */
  narration: string;
  brief: string;
}
/** How the voice should say a name the narration uses. */
export interface Pronunciation {
  name: string;
  sounds: string;
}
export interface Script {
  title: string;
  outro: string;
  /** Names the voice would likely misread; empty for most films. */
  say?: Pronunciation[];
  beats: ScriptBeat[];
}

// The voice reads about 2.7 words a second (measured on finished films), so
// this keeps the film near eighty-five seconds. Longer scripts go back to the
// director once. The prompt asks for 195 to 220; the limit leaves room for
// drafts a little over, since a shortening call resends the whole repository
// (when films were a minute, a limit 10 words over the range sent a third of
// first drafts back, nearly all of them within 30 words of it).
export const SCRIPT_WORD_TARGET = 210;
export const SCRIPT_WORD_LIMIT = 260;
/** The prompt asks for twenty to twenty-six beats; more also goes back once. */
export const MAX_BEATS = 34;
// Far past anything a director writes; only bounds a runaway reply.
const MAX_RAW_BEATS = 64;

const MAX_PRONUNCIATIONS = 4;

/**
 * The director's pronunciations the voice can use: names the narration really
 * says, spelled out in letters, spaces, hyphens and apostrophes only. They go
 * into the voice's directions and come from a model that read a stranger's
 * repository, so nothing that could read as an instruction passes.
 */
function pronunciations(value: unknown, narration: string): Pronunciation[] {
  const spoken = narration.toLowerCase();
  const seen = new Set<string>();
  return records(value)
    .map((entry) => ({
      name: plainText(entry.name).trim(),
      sounds: plainText(entry.sounds).trim(),
    }))
    .filter(({ name, sounds }) => {
      const key = name.toLowerCase();
      if (!key || seen.has(key) || !spoken.includes(key)) return false;
      if (!/^[\p{L}\p{N}][\p{L}\p{N} .+#'-]{0,39}$/u.test(name)) return false;
      if (!/^\p{L}[\p{L}\p{M} '-]{0,39}$/u.test(sounds)) return false;
      if (name.split(" ").length > 3 || sounds.split(" ").length > 4)
        return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_PRONUNCIATIONS);
}

/**
 * The director's script, cleaned. `repository` is the material the director
 * read; sentences naming web addresses it does not contain never reach the
 * voice or the screen (see withoutStrangeAddresses).
 */
export function normalizeScript(
  raw: unknown,
  name: string,
  repository = "",
): Script {
  const input = record(raw);
  let removed = false;
  const clean = (value: unknown) => {
    const line = plainText(value);
    const kept = withoutStrangeAddresses(line, repository);
    if (kept !== line) removed = true;
    return kept;
  };
  const beats = records(input.beats)
    .slice(0, MAX_RAW_BEATS)
    .map((beat) => ({
      scene: clip(beat.scene, 24) || "s",
      narration: writtenLine(clean(beat.narration)),
      brief: clip(beat.brief, 900),
    }))
    .filter((beat) => beat.narration);
  const script = {
    title: clip(clean(input.title) || name, 40),
    outro: wholeWordAccents(clip(clean(input.outro), 60)),
    say: pronunciations(
      input.say,
      beats.map((beat) => beat.narration).join(" "),
    ),
    beats,
  };
  if (removed)
    console.warn(JSON.stringify({ event: "video.script.address_removed" }));
  if (beats.length < 4) throw new Error("The script has too few beats.");
  return script;
}

export function scriptWordCount(script: Script): number {
  return script.beats.reduce(
    (sum, beat) => sum + beat.narration.split(/\s+/).filter(Boolean).length,
    0,
  );
}

/**
 * The script within MAX_BEATS without losing a word: while it has too many
 * beats, the two adjacent beats with the fewest words between them are
 * joined (within one scene when possible). The ending always survives.
 */
export function fitBeats(script: Script): Script {
  if (script.beats.length <= MAX_BEATS) return script;
  const beats = [...script.beats];
  const words = (beat: ScriptBeat) => beat.narration.split(/\s+/).length;
  while (beats.length > MAX_BEATS) {
    let best = -1;
    let bestCost = Infinity;
    for (let i = 0; i + 1 < beats.length; i++) {
      const a = beats[i]!;
      const b = beats[i + 1]!;
      // Joining across scenes moves a scene boundary, so it comes last.
      const cost = words(a) + words(b) + (a.scene === b.scene ? 0 : 1_000);
      if (cost < bestCost) [best, bestCost] = [i, cost];
    }
    const a = beats[best]!;
    const b = beats[best + 1]!;
    beats.splice(best, 2, {
      scene: a.scene,
      narration: `${a.narration} ${b.narration}`,
      brief: clip(`${a.brief} Then: ${b.brief}`, 900),
    });
  }
  return { ...script, beats };
}

/** The script as designers see it: numbered beats with scene and brief. */
export function scriptForDesigners(script: Script): string {
  return script.beats
    .map(
      (beat, index) =>
        `${index}. [${beat.scene}] "${beat.narration}" — ${beat.brief}`,
    )
    .join("\n");
}
