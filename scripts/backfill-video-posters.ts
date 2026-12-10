/**
 * Draws the current engine's poster and still for every stored video and
 * adds them under their engine-versioned names (`poster.e24.jpg`,
 * `still.e24.jpg`). Additive only: a name that already exists is skipped, and
 * the write itself refuses to replace an object (If-None-Match), so nothing
 * stored is ever deleted or overwritten. The video index is not touched.
 * Resumable: run it again and it carries on with what is still missing.
 *
 * Needs the R2 settings, VIDEO_RENDER_CHROME_PATH, and a server running this
 * engine to draw from (`--origin`, its /video-engine/stage.html).
 *
 *   bun run video:posters --origin http://127.0.0.1:3418 [--apply]
 *     [--concurrency 2] [--only owner/repo,...] [--save dir]
 *
 * Without --apply nothing is written; with --save the stills are still drawn
 * and saved to that folder, to check before writing.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ENGINE_VERSION, STAGE_PATH } from "../src/features/explainer/engine";
import { renderExplainerPoster } from "../src/server/explainer/render";
import {
  listStoredVideos,
  readVideoArtifact,
  renderFiles,
  videoVersion,
} from "../src/server/explainer/store";
import { hasObject, putBinaryObject } from "../src/server/storage/r2";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    apply: { type: "boolean", default: false },
    concurrency: { type: "string", default: "2" },
    only: { type: "string" },
    save: { type: "string" },
  },
});
const origin = values.origin?.replace(/\/$/, "");
if (!origin) {
  console.error("Pass --origin, a server running this engine.");
  process.exit(1);
}
process.env.VIDEO_STORE = "r2";
const bucket = process.env.R2_PUBLIC_BUCKET?.trim();
if (!bucket) throw new Error("R2_PUBLIC_BUCKET is not set.");

// The origin must serve this engine, or the stills would be drawn by another.
const stage = await fetch(`${origin}${STAGE_PATH}`);
const html = await stage.text();
if (!stage.ok || !html.includes(`v=${ENGINE_VERSION}`))
  throw new Error(`${origin} does not serve engine ${ENGINE_VERSION}.`);

const only = values.only ? new Set(values.only.toLowerCase().split(",")) : null;
const stored = (await listStoredVideos()).filter(
  ({ owner, repo }) => !only || only.has(`${owner}/${repo}`.toLowerCase()),
);
console.log(
  `${stored.length} stored videos; engine ${ENGINE_VERSION}; ${values.apply ? "APPLY" : "dry run"}`,
);

const posterName = renderFiles("poster.jpg")[0]!;
const stillName = renderFiles("still.jpg")[0]!;
const counts = { done: 0, skipped: 0, failed: 0, missing: 0 };

async function backfill(owner: string, repo: string) {
  const artifact = await readVideoArtifact(owner, repo);
  const version = artifact && videoVersion(artifact.createdAt);
  if (!artifact || !version) {
    counts.missing++;
    console.log(`missing  ${owner}/${repo} (no readable artifact)`);
    return;
  }
  const folder = `video/v1/${encodeURIComponent(owner.toLowerCase())}/${encodeURIComponent(repo.toLowerCase())}/${version}`;
  const keys = {
    poster: `${folder}/${posterName}`,
    still: `${folder}/${stillName}`,
  };
  const [hasPoster, hasStill] = await Promise.all([
    hasObject(bucket!, keys.poster),
    hasObject(bucket!, keys.still),
  ]);
  if (hasPoster && hasStill) {
    counts.skipped++;
    console.log(`exists   ${folder}`);
    return;
  }
  if (!values.apply) {
    counts.done++;
    if (!hasPoster) console.log(`would write ${keys.poster}`);
    if (!hasStill) console.log(`would write ${keys.still}`);
    // A dry run with --save still draws them, to look at before writing.
    if (!values.save) return;
  }
  const started = Date.now();
  try {
    const render = () => renderExplainerPoster({ artifact, origin: origin! });
    const { poster, still } = await render().catch(render);
    if (values.save) {
      const name = `${owner}__${repo}`.toLowerCase();
      await mkdir(values.save, { recursive: true });
      await writeFile(join(values.save, `${name}.poster.jpg`), poster);
      await writeFile(join(values.save, `${name}.still.jpg`), still);
    }
    if (!values.apply) return;
    // Never over an existing object: R2 refuses the write instead.
    const put = (key: string, body: Buffer) =>
      putBinaryObject(bucket!, key, body, "image/jpeg", { ifNoneMatch: true });
    if (!hasPoster) await put(keys.poster, poster);
    if (!hasStill) await put(keys.still, still);
    counts.done++;
    console.log(
      `wrote    ${folder} ${posterName} ${stillName} (${Date.now() - started} ms)`,
    );
  } catch (error) {
    counts.failed++;
    console.log(
      `FAILED   ${owner}/${repo}: ${error instanceof Error ? error.message.slice(0, 300) : "unknown"}`,
    );
  }
}

const queue = [...stored];
const workers = Array.from(
  { length: Math.max(1, Number(values.concurrency) || 1) },
  async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      await backfill(next.owner, next.repo);
  },
);
await Promise.all(workers);
console.log(
  `${values.apply ? "written" : "to write"} ${counts.done}, already there ${counts.skipped}, failed ${counts.failed}, unreadable ${counts.missing}`,
);
process.exit(counts.failed > 0 ? 1 : 0);
