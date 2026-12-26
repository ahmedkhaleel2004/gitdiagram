/**
 * Deletes a repository's stored public diagram (an owner asked for it):
 * the artifact, its preview sidecar, its stored layouts (every layout
 * version; src/server/diagram-layout/keys.ts), its drawn README pictures
 * (src/server/og/picture-keys.ts), its longer explanation
 * (src/server/walkthrough/keys.ts), its failure status and its
 * browse index entry. Shared caches may keep a layout a day more, but the
 * layout route itself stops answering it at once. Dry run unless --apply.
 * Needs the R2 and Upstash settings in the environment; afterwards POST { diagram: { username, repo } } to
 * /api/internal/revalidate with CRON_SECRET to drop the cached pages.
 *
 *   bun scripts/delete-diagram.ts owner/repo [--apply]
 */
import { storedLayoutPrefix } from "../src/server/diagram-layout/keys";
import { storedPicturePrefix } from "../src/server/og/picture-keys";
import { removeBrowseIndexEntry } from "../src/server/storage/browse-diagrams";
import {
  getPublicLocation,
  getPublicPreviewKey,
} from "../src/server/storage/cache-key";
import { deleteObject, hasObject, listObjects } from "../src/server/storage/r2";
import { upstashCommand } from "../src/server/storage/upstash";
import { walkthroughKey } from "../src/server/walkthrough/keys";

const [target, ...flags] = process.argv.slice(2);
const [username, repo] = (target ?? "").toLowerCase().split("/");
if (!username || !repo) {
  console.error("Usage: bun scripts/delete-diagram.ts owner/repo [--apply]");
  process.exit(1);
}
const apply = flags.includes("--apply");

const location = getPublicLocation(username, repo);
const keys = [
  location.artifactKey,
  getPublicPreviewKey(username, repo),
  walkthroughKey(username, repo),
];
for (const key of keys) {
  const exists = await hasObject(location.bucket, key);
  console.log(`${exists ? "found  " : "missing"} ${key}`);
  if (exists && apply) {
    await deleteObject(location.bucket, key);
    console.log(`deleted ${key}`);
  }
}

// Layouts and pictures live next to the diagram unless DIAGRAM_LAYOUT_BUCKET
// names another bucket (src/server/diagram-layout/store.ts).
const layoutBucket =
  process.env.DIAGRAM_LAYOUT_BUCKET?.trim() || location.bucket;
for (const prefix of [
  storedLayoutPrefix(username, repo),
  storedPicturePrefix(username, repo),
]) {
  const stored = await listObjects(layoutBucket, prefix);
  if (stored.length === 0) console.log(`missing ${prefix}*`);
  for (const { key } of stored) {
    console.log(`found   ${key}`);
    if (apply) {
      await deleteObject(layoutBucket, key);
      console.log(`deleted ${key}`);
    }
  }
}

const videoFiles = await listObjects(
  location.bucket,
  `video/v1/${username}/${repo}/`,
);
if (videoFiles.length > 0)
  console.log(
    `${videoFiles.length} video files are stored too; this script leaves them.`,
  );

if (apply) {
  await upstashCommand<number>(["DEL", location.statusKey]);
  const listed = await removeBrowseIndexEntry({ username, repo });
  console.log(listed ? "removed from browse index" : "not in browse index");
} else {
  console.log("Dry run. Pass --apply to delete.");
}
