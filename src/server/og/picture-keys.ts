import { createHash } from "node:crypto";

/*
 * How a drawn README picture is named in storage: every picture of one
 * repository under one folder, so deleting a diagram
 * (scripts/delete-diagram.ts) finds them all with a single listing, and each
 * named by the picture code's version and a hash of the graph it was drawn
 * from. Plain functions, no `server-only`, so scripts can import them.
 */

const segment = (value: string) =>
  encodeURIComponent(value.trim().toLowerCase());

/** The folder holding every drawn picture of `owner/repo`. */
export function storedPicturePrefix(owner: string, repo: string): string {
  return `diagram-picture/v1/${segment(owner)}/${segment(repo)}/`;
}

/** The picture of one graph, drawn by one version of the picture code. */
export function storedPictureKey(
  version: string,
  owner: string,
  repo: string,
  graphHash: string,
): string {
  return `${storedPicturePrefix(owner, repo)}${segment(version)}-${graphHash}.png`;
}

/** What a picture is drawn from (the graph), as a short hash. */
export function pictureGraphHash(graph: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(graph))
    .digest("hex")
    .slice(0, 32);
}
