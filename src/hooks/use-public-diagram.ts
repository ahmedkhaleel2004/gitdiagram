"use client";

import { useEffect, useState } from "react";

import { recordRecentDiagram } from "~/features/recent/recent-diagrams";

export interface PublicDiagram {
  owner: string;
  repo: string;
  lastSuccessfulAt: string;
}

/**
 * The repository's diagram once it is known to be public and stored, or null.
 * Only then may the page offer README embeds or add it to the recent list,
 * which this also does. It never asks the server: the page, the stored state
 * and the end of a run each say so themselves (public-copy.ts), and asking
 * would put a private repository's name in a public address.
 */
export function usePublicDiagram({
  owner,
  repo,
  ready,
  knownPublicAt,
}: {
  owner: string;
  repo: string;
  /** A finished diagram is on screen. */
  ready: boolean;
  /** When that diagram's public copy was stored, if it has one. */
  knownPublicAt?: string | null;
}): PublicDiagram | null {
  const [found, setFound] = useState<PublicDiagram | null>(null);

  useEffect(() => {
    if (!ready || !knownPublicAt) return;
    const diagram = { owner, repo, lastSuccessfulAt: knownPublicAt };
    setFound(diagram);
    recordRecentDiagram(diagram);
  }, [knownPublicAt, owner, ready, repo]);

  // Checked against what is on screen now: a new run that turns out private,
  // or was not saved, takes the offer back at once.
  return ready &&
    found?.owner === owner &&
    found.repo === repo &&
    found.lastSuccessfulAt === knownPublicAt
    ? found
    : null;
}
