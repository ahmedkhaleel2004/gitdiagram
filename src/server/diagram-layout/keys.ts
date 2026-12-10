import { createHash } from "node:crypto";

/*
 * How a public diagram's stored layouts are named: the diagram by a hash of
 * its Mermaid source, and in the bucket every layout version of one
 * repository under one folder, so deleting a diagram
 * (scripts/delete-diagram.ts) finds them all with a single listing. Plain
 * functions, no `server-only`, so scripts can import them.
 */

/** A diagram's Mermaid source as a short, URL-safe hash. */
export function diagramChartHash(diagram: string): string {
  return createHash("sha256").update(diagram).digest("hex").slice(0, 32);
}

const segment = (value: string) =>
  encodeURIComponent(value.trim().toLowerCase());

/** The folder holding every stored layout of `owner/repo`. */
export function storedLayoutPrefix(owner: string, repo: string): string {
  return `diagram-layout/v2/${segment(owner)}/${segment(repo)}/`;
}

/** The stored layout of `owner/repo` for one layout version. */
export function storedLayoutKey(
  version: string,
  owner: string,
  repo: string,
): string {
  return `${storedLayoutPrefix(owner, repo)}${segment(version)}.json`;
}
