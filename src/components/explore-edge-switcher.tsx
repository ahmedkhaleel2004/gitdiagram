"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import {
  chooseExploreEdge,
  currentExploreEdge,
  DEFAULT_EXPLORE_EDGE,
  EXPLORE_EDGES,
  subscribeExploreEdge,
  type ExploreEdgeId,
} from "~/features/diagram/explore-edges";
import { isProductionSponsorHost } from "~/lib/sponsor-campaign";
import { cn } from "~/lib/utils";

import styles from "./explore-edge-switcher.module.css";

/** How Explore meets the screen's edges: the default on the server, then
 *  whatever `?edge=` asks for. */
export function useExploreEdge(): ExploreEdgeId {
  return useSyncExternalStore(
    subscribeExploreEdge,
    currentExploreEdge,
    () => DEFAULT_EXPLORE_EDGE,
  );
}

/**
 * A small pill in Explore's bottom corner for trying its edges. Only on
 * preview hosts, or on the live site with `?edge=` in the address.
 */
export function ExploreEdgeSwitcher() {
  const edge = useExploreEdge();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(
      new URLSearchParams(location.search).has("edge") ||
        !isProductionSponsorHost(location.hostname),
    );
  }, []);
  if (!shown) return null;
  return (
    <div
      className={cn("e6-key-quiet", styles.pill)}
      role="radiogroup"
      aria-label="Explore's edges (trial)"
      data-edge-switcher=""
    >
      <span className={styles.kicker} aria-hidden="true">
        Edges
      </span>
      {EXPLORE_EDGES.map(({ id, name, note }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={id === edge}
          title={note}
          className={styles.option}
          onClick={() => chooseExploreEdge(id)}
        >
          <span className="e6-led" data-on={id === edge} aria-hidden />
          {name}
        </button>
      ))}
    </div>
  );
}
