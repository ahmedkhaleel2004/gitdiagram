// Writes walkthroughs into a local folder, never to storage.
// bun --conditions=react-server experiments/repo-walkthrough/write.ts <out dir> owner/repo ...
import { appendFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readWalkthroughSource } from "~/server/walkthrough/source";
import { writeWalkthroughOf, type Spending } from "~/server/walkthrough/write";
import { keepReplies } from "./replies";
import { walkthroughKey } from "~/server/walkthrough/keys";

const [out = "", ...slugs] = process.argv.slice(2);
const apiKey = (
  await Bun.file(`${process.env.HOME}/.config/gitdiagram/sarvam-api-key`).text()
).trim();
const queue = [...slugs];
async function worker() {
  for (let slug = queue.shift(); slug; slug = queue.shift()) {
    const [owner, repo] = slug.split("/") as [string, string];
    const started = Date.now();
    const spent: Spending = { rupees: 0, inputTokens: 0, outputTokens: 0 };
    let row: Record<string, unknown> = { slug };
    try {
      const source = await readWalkthroughSource(owner, repo);
      const readMs = Date.now() - started;
      const made = await writeWalkthroughOf({ slug, source, apiKey, spent });
      const file = join(out, walkthroughKey(owner, repo));
      await mkdir(join(file, ".."), { recursive: true });
      await Bun.write(file, JSON.stringify(made.walkthrough, null, 1));
      const { flow, parts, choices, start } = made.walkthrough;
      row = {
        slug,
        ok: true,
        readMs,
        kept: [flow.length, parts.length, choices.length, start.length],
        dropped: made.dropped,
        changed: made.changed,
      };
    } catch (error) {
      row = { slug, ok: false, error: String(error).slice(0, 300) };
    }
    row = { ...row, ms: Date.now() - started, ...spent };
    console.log(JSON.stringify(row));
    const log = join(out, "log.jsonl");
    appendFileSync(log, `${JSON.stringify(row)}\n`);
  }
}
await mkdir(out, { recursive: true });
await keepReplies(join(out, "../replies"));
// Nearly all of it is waiting for a model. Eight leaves visitors' runs their room.
await Promise.all(Array.from({ length: Math.min(8, slugs.length) }, worker));
