import { untilAborted } from "~/lib/abort";
import { fetchExplainerVideo, type ExplainerVideoState } from "./api";

/**
 * Lookups of a repository's stored video, shared by everything on the page
 * that asks (the Video panel, its polling, a run that lost its connection),
 * so lookups made at the same time are one request. Nothing is kept after it.
 */
const pending = new Map<string, Promise<ExplainerVideoState>>();

export const videoKey = (username: string, repo: string) =>
  `${username}/${repo}`.toLowerCase();

/**
 * What the server has for a repository now. A lookup already under way is
 * joined rather than repeated; `signal` only stops this caller waiting.
 */
export function lookUpStoredVideo(
  username: string,
  repo: string,
  signal?: AbortSignal,
): Promise<ExplainerVideoState> {
  const key = videoKey(username, repo);
  let lookup = pending.get(key);
  if (!lookup) {
    lookup = fetchExplainerVideo(username, repo).finally(() =>
      pending.delete(key),
    );
    pending.set(key, lookup);
  }
  return untilAborted(lookup, signal);
}
