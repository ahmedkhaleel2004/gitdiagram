import "server-only";

import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, sep } from "node:path";
import { ENGINE_VERSION } from "~/features/explainer/engine";
import { PICTURE_ID, type VideoArtifact } from "~/features/explainer/types";
import { readRequiredEnv } from "~/server/storage/config";
import {
  deleteObject,
  getBinaryObject,
  getJsonObject,
  getObjectInfo,
  hasObject,
  listObjects,
  presignObjectDownload,
  putBinaryObject,
  putJsonObject,
} from "~/server/storage/r2";
import { SITE_URL } from "~/lib/site";
import { notifyIndexNow } from "~/server/visibility/indexnow";
import { indexVideo } from "./video-index";

// Explainer videos live beside diagrams but under their own prefix, so they can
// never collide with or overwrite a diagram artifact. Everything a video
// references (narration clips, renders) sits under its own version folder, so a
// regenerated video never mixes with the files of the one it replaced and every
// file can be cached forever. The version a regeneration replaced keeps its
// files until the next one, so a tab that still has it open plays and
// downloads on; older versions and renders drawn by an older engine are
// deleted (see pruneVideoFiles).
const segment = (value: string) =>
  encodeURIComponent(value.trim().toLowerCase());
const prefix = (username: string, repo: string) =>
  `video/v1/${segment(username)}/${segment(repo)}`;
const clipName = (index: number) =>
  `beat-${String(index).padStart(2, "0")}.mp3`;
const pictureName = (id: string) => `picture-${id}`;

export type RenderName =
  "landscape.mp4" | "vertical.mp4" | "poster.jpg" | "still.jpg";

// Every render is drawn by the scene engine, so an engine change makes new
// ones: the engine version is part of their file names (`landscape.e24.mp4`,
// `poster.e24.jpg`). A poster or still the current engine has not drawn yet
// falls back to the newest older one, and then to the unversioned name posters
// had before engine 24, since a slightly older still beats a missing link
// preview. Those fallbacks are never pruned while a newer one is missing.
const engineFile = (name: RenderName, engine: number) =>
  name.replace(/\.(mp4|jpg)$/, `.e${engine}.$1`);

/** The first engine whose posters carry its version. */
const VERSIONED_POSTER_ENGINE = 24;

/**
 * The stored names a render may have, best first: the current engine's, then
 * (posters and stills only) older engines' and the legacy unversioned name.
 */
export function renderFiles(name: RenderName): string[] {
  const engine = Number(ENGINE_VERSION);
  if (name.endsWith(".mp4")) return [engineFile(name, engine)];
  const files: string[] = [];
  for (let e = engine; e >= VERSIONED_POSTER_ENGINE; e--)
    files.push(engineFile(name, e));
  return [...files, name];
}

const renderFile = (name: RenderName) => renderFiles(name)[0]!;

/** A video's version is its creation time; it names the folder its files live in. */
export function videoVersion(createdAt: string): string | null {
  const ms = Date.parse(createdAt);
  return Number.isFinite(ms) ? String(ms) : null;
}

function versionedKey(
  username: string,
  repo: string,
  createdAt: string,
  name: string,
): string {
  const version = videoVersion(createdAt);
  if (!version) throw new Error("Invalid video version.");
  return `${prefix(username, repo)}/${version}/${name}`;
}

/** Local disk in development so testing never writes production storage. */
export function videoStoreBackend(): "local" | "r2" {
  const configured = process.env.VIDEO_STORE?.trim();
  if (configured === "local" || configured === "r2") return configured;
  return process.env.NODE_ENV === "production" ? "r2" : "local";
}

const localPath = (key: string) => join(process.cwd(), ".video-cache", key);
const bucket = () => readRequiredEnv("R2_PUBLIC_BUCKET");

async function readLocal(key: string): Promise<Buffer | null> {
  try {
    return await readFile(localPath(key));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeLocal(key: string, body: Buffer | string) {
  const path = localPath(key);
  await mkdir(dirname(path), { recursive: true });
  // Write then rename so a reader never sees a half-written file; the temp
  // name is unique, so two writes of one file never share it.
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, body);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readObject(key: string): Promise<Buffer | null> {
  return videoStoreBackend() === "local"
    ? readLocal(key)
    : getBinaryObject(bucket(), key);
}

export async function readVideoArtifact(
  username: string,
  repo: string,
): Promise<VideoArtifact | null> {
  const key = `${prefix(username, repo)}/artifact.json`;
  if (videoStoreBackend() === "local") {
    const body = await readLocal(key);
    return body ? (JSON.parse(body.toString("utf8")) as VideoArtifact) : null;
  }
  return getJsonObject<VideoArtifact>(bucket(), key);
}

/** Whether a video's canonical artifact record exists (HeadObject on R2). */
export async function hasVideoArtifact(
  username: string,
  repo: string,
): Promise<boolean> {
  const key = `${prefix(username, repo)}/artifact.json`;
  if (videoStoreBackend() === "local") {
    try {
      await stat(localPath(key));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  return hasObject(bucket(), key);
}

/**
 * A video as the site hands it to browsers: what it cost to make stays on
 * the server (videos are also sold, and the price is not the cost).
 */
export function publicVideoArtifact(artifact: VideoArtifact): VideoArtifact {
  const stats = {
    ...artifact.stats,
    plannerCostUsd: null,
    inputTokens: null,
    outputTokens: null,
  };
  delete stats.voiceCostUsd;
  return { ...artifact, stats };
}

export async function readVoiceClip(
  username: string,
  repo: string,
  createdAt: string,
  index: number,
): Promise<Buffer | null> {
  return readObject(versionedKey(username, repo, createdAt, clipName(index)));
}

/** A README picture stored with a video (PNG, JPEG or WebP), by id. */
export async function readPicture(
  username: string,
  repo: string,
  createdAt: string,
  id: string,
): Promise<Buffer | null> {
  if (!PICTURE_ID.test(id)) return null;
  return readObject(versionedKey(username, repo, createdAt, pictureName(id)));
}

/**
 * Clips and pictures first, artifact last: the artifact is what makes a video
 * visible. Then the CDN's copy of the old answer is dropped, and only after
 * that are files pruned, so nothing cached points at a deleted file.
 */
export async function writeVideo(
  artifact: VideoArtifact,
  clips: Buffer[],
  pictures: Array<{ id: string; mediaType: string; bytes: Buffer }> = [],
) {
  const { owner, repo } = artifact.meta;
  const clipKey = (index: number) =>
    versionedKey(owner, repo, artifact.createdAt, clipName(index));
  const pictureKey = (id: string) =>
    versionedKey(owner, repo, artifact.createdAt, pictureName(id));
  const artifactKey = `${prefix(owner, repo)}/artifact.json`;
  // The version this one replaces, read before it is overwritten: its files
  // stay, so tabs still showing it keep working. Null when there is none;
  // undefined when it cannot be read, and then no older folder is pruned.
  const replaced = await readVideoArtifact(owner, repo).then(
    (published) => (published ? videoVersion(published.createdAt) : null),
    () => undefined,
  );
  if (videoStoreBackend() === "local") {
    await Promise.all([
      ...clips.map((clip, index) => writeLocal(clipKey(index), clip)),
      ...pictures.map((p) => writeLocal(pictureKey(p.id), p.bytes)),
    ]);
    await writeLocal(artifactKey, JSON.stringify(artifact));
  } else {
    await Promise.all([
      ...clips.map((clip, index) =>
        putBinaryObject(bucket(), clipKey(index), clip, "audio/mpeg"),
      ),
      ...pictures.map((p) =>
        putBinaryObject(bucket(), pictureKey(p.id), p.bytes, p.mediaType),
      ),
    ]);
    await putJsonObject(bucket(), artifactKey, artifact);
    await indexVideo(artifact);
    // Best effort and never throws: search engines hear about the watch page.
    void notifyIndexNow([
      `${SITE_URL}/${owner.toLowerCase()}/${repo.toLowerCase()}/video`,
    ]);
  }
  await pruneVideoFiles(artifact, replaced);
}

/**
 * A stored render, or null. `current` says whether the current engine drew it
 * (false for a poster or still read from an older fallback name).
 */
export async function readRender(
  artifact: Pick<VideoArtifact, "createdAt"> & {
    meta: Pick<VideoArtifact["meta"], "owner" | "repo">;
  },
  name: RenderName,
): Promise<{ body: Buffer; current: boolean } | null> {
  const { owner, repo } = artifact.meta;
  const files = renderFiles(name);
  const primaryKey = versionedKey(owner, repo, artifact.createdAt, files[0]!);
  if (files.length === 1 || videoStoreBackend() === "local") {
    for (const [index, file] of files.entries()) {
      const body = await readObject(
        versionedKey(owner, repo, artifact.createdAt, file),
      );
      if (body) return { body, current: index === 0 };
    }
    return null;
  }
  // Probe older fallback names in parallel with reading the current engine's
  // file so legacy posters/stills take at most 2 R2 round trips instead of N.
  const fallbackKeys = files
    .slice(1)
    .map((file) => versionedKey(owner, repo, artifact.createdAt, file));
  const [primary, ...fallbackExists] = await Promise.all([
    readObject(primaryKey),
    ...fallbackKeys.map((key) => hasObject(bucket(), key).catch(() => false)),
  ]);
  if (primary) return { body: primary, current: true };
  for (let i = 0; i < fallbackKeys.length; i += 1) {
    if (!fallbackExists[i]) continue;
    const body = await readObject(fallbackKeys[i]!);
    if (body) return { body, current: false };
  }
  return null;
}

export async function hasRender(
  artifact: VideoArtifact,
  name: RenderName,
): Promise<boolean> {
  const { owner, repo } = artifact.meta;
  const key = versionedKey(owner, repo, artifact.createdAt, renderFile(name));
  if (videoStoreBackend() === "local") {
    try {
      await stat(localPath(key));
      return true;
    } catch {
      return false;
    }
  }
  return hasObject(bucket(), key);
}

/**
 * When a stored render was last written (ms), or null if it does not exist.
 * A poster can be remade under the same name, so its URLs carry this stamp:
 * each remake gets a fresh URL past every cache that kept the old one.
 */
export async function renderStamp(
  artifact: VideoArtifact,
  name: RenderName,
): Promise<number | null> {
  const { owner, repo } = artifact.meta;
  const files = renderFiles(name);
  if (videoStoreBackend() === "local") {
    for (const file of files) {
      const key = versionedKey(owner, repo, artifact.createdAt, file);
      const info = await stat(localPath(key)).catch(() => null);
      if (info) return Math.round(info.mtimeMs);
    }
    return null;
  }
  const infos = await Promise.all(
    files.map((file) =>
      getObjectInfo(
        bucket(),
        versionedKey(owner, repo, artifact.createdAt, file),
      ),
    ),
  );
  for (const info of infos) {
    if (info)
      return info.lastModified?.getTime() ?? Date.parse(artifact.createdAt);
  }
  return null;
}

export async function writeRender(
  artifact: VideoArtifact,
  name: RenderName,
  body: Buffer,
) {
  const { owner, repo } = artifact.meta;
  const key = versionedKey(owner, repo, artifact.createdAt, renderFile(name));
  if (videoStoreBackend() === "local") await writeLocal(key, body);
  else
    await putBinaryObject(
      bucket(),
      key,
      body,
      name.endsWith(".mp4") ? "video/mp4" : "image/jpeg",
    );
  // A new MP4 replaces any drawn by an older engine.
  if (name.endsWith(".mp4")) await pruneVideoFiles(artifact);
}

/**
 * Files a video no longer needs: current MP4s drawn by an older engine, older
 * posters and stills once the current engine has drawn theirs,
 * and, given `replaced` (the published version this one replaced, or null if
 * none), every older version's folder but that one's. The replaced version
 * stays so tabs still showing it keep working until the next regeneration;
 * folders of uploads that failed before being published go. Only older
 * files are named, so a server still running an older release during a
 * deploy never deletes a newer one's files.
 */
export function staleVideoKeys(
  keys: string[],
  artifact: VideoArtifact,
  replaced?: string | null,
): string[] {
  const version = videoVersion(artifact.createdAt);
  if (!version) return [];
  const root = `${prefix(artifact.meta.owner, artifact.meta.repo)}/`;
  const engine = Number(ENGINE_VERSION);
  const files = keys.flatMap((key) => {
    if (!key.startsWith(root)) return [];
    const [folder, name, ...rest] = key.slice(root.length).split("/");
    if (!name || rest.length > 0 || !/^\d+$/.test(folder!)) return [];
    return [{ key, folder: folder!, name }];
  });
  const names = new Set(
    files.filter((file) => file.folder === version).map((file) => file.name),
  );
  return files
    .filter(({ folder, name }) => {
      if (folder !== version)
        return (
          replaced !== undefined &&
          Number(folder) < Number(version) &&
          folder !== replaced
        );
      // Unversioned posters (from before engine 24) are a fallback: kept.
      const drawn = /^(.+)\.e(\d+)\.(mp4|jpg)$/.exec(name);
      if (!drawn) return false;
      const drawnBy = Number(drawn[2]);
      if (drawn[3] === "mp4") return drawnBy < engine;
      // Versioned posters from before engine 24 were never read again. A later
      // older one is a fallback until the current engine's has been made.
      if (drawnBy < VERSIONED_POSTER_ENGINE) return true;
      return (
        drawnBy < engine && names.has(`${drawn[1]}.e${engine}.${drawn[3]}`)
      );
    })
    .map(({ key }) => key);
}

async function listVideoKeys(root: string): Promise<string[]> {
  if (videoStoreBackend() === "r2")
    return (await listObjects(bucket(), root)).map((object) => object.key);
  const entries = await readdir(localPath(root), { recursive: true }).catch(
    () => [] as string[],
  );
  return entries.map((entry) => `${root}${entry.split(sep).join("/")}`);
}

/**
 * Delete the files a video no longer uses (see staleVideoKeys); resolves how
 * many went. Never throws: a leftover file only costs storage.
 */
async function pruneVideoFiles(
  artifact: VideoArtifact,
  replaced?: string | null,
): Promise<number> {
  // VIDEO_PRUNE=off keeps every file: a preview that writes to production
  // storage with a newer engine must not delete what production still serves.
  if (process.env.VIDEO_PRUNE?.trim().toLowerCase() === "off") return 0;
  try {
    const root = `${prefix(artifact.meta.owner, artifact.meta.repo)}/`;
    const stale = staleVideoKeys(await listVideoKeys(root), artifact, replaced);
    for (let index = 0; index < stale.length; index += 20)
      await Promise.all(
        stale
          .slice(index, index + 20)
          .map((key) =>
            videoStoreBackend() === "r2"
              ? deleteObject(bucket(), key)
              : rm(localPath(key), { force: true }),
          ),
      );
    // Locally, folders emptied by the prune go too (rmdir leaves any in use).
    if (videoStoreBackend() === "local")
      for (const folder of new Set(stale.map((key) => dirname(key))))
        await rmdir(localPath(folder)).catch(() => undefined);
    if (stale.length > 0)
      console.info(
        JSON.stringify({
          event: "video.pruned",
          repository: artifact.repository,
          files: stale.length,
        }),
      );
    return stale.length;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "video.prune_failed",
        repository: artifact.repository,
        error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      }),
    );
    return 0;
  }
}

/**
 * Where a browser can download a render: a short-lived signed R2 URL in
 * production (large files never pass through a function), or null locally,
 * where the file route streams the bytes itself.
 */
export async function renderDownloadUrl(
  artifact: VideoArtifact,
  name: RenderName,
  filename: string,
): Promise<string | null> {
  if (videoStoreBackend() === "local") return null;
  const { owner, repo } = artifact.meta;
  return presignObjectDownload(
    bucket(),
    versionedKey(owner, repo, artifact.createdAt, renderFile(name)),
    { filename, expiresInSeconds: 60 * 60 },
  );
}

/** Every repository with a stored video, newest first (for the sitemap). */
export async function listStoredVideos(): Promise<
  Array<{ owner: string; repo: string; updatedAt: Date | null }>
> {
  const pattern = /^video\/v1\/([^/]+)\/([^/]+)\/artifact\.json$/;
  let objects: Array<{ key: string; lastModified: Date | null }>;
  if (videoStoreBackend() === "local") {
    const root = join(process.cwd(), ".video-cache", "video", "v1");
    const owners = await readdir(root).catch(() => [] as string[]);
    objects = (
      await Promise.all(
        owners.map(async (owner) =>
          (await readdir(join(root, owner)).catch(() => [] as string[])).map(
            (repo) => ({
              key: `video/v1/${owner}/${repo}/artifact.json`,
              lastModified: null,
            }),
          ),
        ),
      )
    ).flat();
  } else objects = await listObjects(bucket(), "video/v1/");
  return objects
    .flatMap((object) => {
      const match = pattern.exec(object.key);
      return match
        ? [
            {
              owner: decodeURIComponent(match[1]!),
              repo: decodeURIComponent(match[2]!),
              updatedAt: object.lastModified,
            },
          ]
        : [];
    })
    .sort(
      (a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0),
    );
}
