/**
 * How reliably the director says how a project's name is pronounced, and what
 * the voice then does with it: writes one script (director only) and, with
 * --voice, records the whole take to out/<name>.mp3 through production's code.
 *
 *   bun --conditions=react-server experiments/video-ending/names.ts owner/repo [--voice] [--tag 2]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFilmWriters } from "~/server/explainer/director";
import { narrateBeats } from "~/server/explainer/narration";
import { readRepositoryForVideo } from "~/server/explainer/repository";
import { scriptWordCount } from "~/server/explainer/script";

const [slug = "", ...flags] = process.argv.slice(2);
const [username = "", repo = ""] = slug.split("/");
const tag = flags.includes("--tag") ? flags[flags.indexOf("--tag") + 1] : "1";
const repository = await readRepositoryForVideo({ username, repo });
const writers = createFilmWriters(
  repository.prompt,
  { model: "claude-opus-5-5", effort: "low" },
  { images: repository.pictures },
);
const script = await writers.direct();
console.log(
  `${slug} #${tag}: ${scriptWordCount(script)} words, say ${JSON.stringify(script.say)}\n  ${script.beats
    .slice(-3)
    .map((beat) => beat.narration)
    .join(" ")}\n  Outro: ${script.outro}`,
);
if (flags.includes("--voice")) {
  const out = join(process.cwd(), "experiments", "video-ending", "out");
  await mkdir(out, { recursive: true });
  const { clips, timing } = await narrateBeats(script.beats, script.say);
  const file = join(out, `${repo}-${tag}`);
  await writeFile(`${file}.mp3`, clips[0]!);
  await writeFile(`${file}.json`, JSON.stringify({ script, timing }, null, 2));
  console.log(
    `  voiced: ${timing.DURATION}s, speech ends ${timing.SPEECH_END}s`,
  );
}
