import "server-only";

import type { DiagramGraph } from "~/features/diagram/graph";
import { cloudflareContext } from "~/server/cloudflare-context";
import { layoutBucket } from "~/server/diagram-layout/store";
import {
  DIAGRAM_PICTURE_CACHE_HEADERS,
  createDiagramPicture,
} from "~/server/og/diagram-picture";
import { drawPictureOf } from "~/server/og/emoji";
import { pictureGraphHash, storedPictureKey } from "~/server/og/picture-keys";
import { getBinaryObject, putBinaryObject } from "~/server/storage/r2";

/*
 * A README picture is drawn once per diagram and picture version, then
 * stored next to the diagram and only read after that. The page cache
 * alone redrew every picture after each deploy (its keys carry the build)
 * and once a day. Stored only on Cloudflare: a local run draws and keeps
 * nothing, so it never writes to production's bucket.
 */

function pictureVersion(): string {
  return process.env.DIAGRAM_PICTURE_VERSION ?? "";
}

function log(event: string, fields: Record<string, unknown>) {
  console.error(JSON.stringify({ event, ...fields }));
}

async function drawPicture(data: {
  username: string;
  repo: string;
  graph: DiagramGraph;
}): Promise<{ png: Buffer; whole: boolean }> {
  try {
    return await drawPictureOf(
      data,
      createDiagramPicture,
      `${data.username}/${data.repo}`,
    );
  } catch (error) {
    log("diagram_picture.draw_failed", {
      repo: `${data.username}/${data.repo}`,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** The README picture of a public diagram, read from storage or drawn. */
export async function diagramPictureResponse(data: {
  username: string;
  repo: string;
  graph: DiagramGraph;
}): Promise<Response> {
  const version = pictureVersion();
  const stored = Boolean(cloudflareContext()) && version !== "";
  const key = stored
    ? storedPictureKey(
        version,
        data.username,
        data.repo,
        pictureGraphHash(data.graph),
      )
    : null;

  let png: Buffer | null = null;
  if (key) {
    try {
      png = await getBinaryObject(layoutBucket(), key);
    } catch (error) {
      // Drawing it is the same picture, only slower.
      log("diagram_picture.read_failed", {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (!png) {
    const drawn = await drawPicture(data);
    png = drawn.png;
    // One without its emoji is not kept: the next ask tries for them again.
    if (key && drawn.whole) {
      try {
        await putBinaryObject(layoutBucket(), key, png, "image/png");
      } catch (error) {
        log("diagram_picture.store_failed", {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return new Response(new Uint8Array(png), {
    headers: {
      "Content-Type": "image/png",
      ...DIAGRAM_PICTURE_CACHE_HEADERS,
    },
  });
}
