"use client";

import { useEffect, useState } from "react";

import { toRepoKey } from "./catalog";
import type { RepoNameParts } from "./renames";

/**
 * Which names are old ones, as the browse index records it (true: GitHub
 * answers under a newer name). Asked once per name per page view.
 */
const known = new Map<string, Promise<boolean | undefined>>();

function lookUpOldName(key: string): Promise<boolean | undefined> {
  let pending = known.get(key);
  if (!pending) {
    // The video gallery needs the diagram index only to resolve duplicates.
    pending = import("./index-client")
      .then(({ loadBrowsePage }) => loadBrowsePage({ q: key }))
      .then((page) => {
        const entry = page?.items.find((item) => toRepoKey(item) === key);
        return entry ? entry.renamed === true : undefined;
      })
      // Unknown: the list keeps its own order. Asked again next page view.
      .catch(() => undefined);
    known.set(key, pending);
  }
  return pending;
}

/**
 * Whether each of `names` is an old name, once the browse index has said
 * (undefined until then, or when it does not list the name). Callers pass
 * only the few names that have a double beside them in their list.
 */
export function useOldNames(names: readonly RepoNameParts[]) {
  // One string, so the effect runs only when the names change.
  const wanted = [...new Set(names.map(toRepoKey))].sort().join("\n");
  const [answers, setAnswers] = useState<Record<string, boolean | undefined>>(
    {},
  );

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    for (const key of wanted.split("\n")) {
      void lookUpOldName(key).then((old) => {
        if (!live || old === undefined) return;
        setAnswers((last) =>
          last[key] === old ? last : { ...last, [key]: old },
        );
      });
    }
    return () => {
      live = false;
    };
  }, [wanted]);

  return (name: RepoNameParts): boolean | undefined => answers[toRepoKey(name)];
}
