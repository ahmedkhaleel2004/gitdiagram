"use client";

import { useEffect, useMemo, useState } from "react";

import { toRepoKey } from "./catalog";
import type { RepoNameParts } from "./renames";

/**
 * Which names are old ones, as the browse index records it (true: GitHub
 * answers under a newer name). Asked once per name per page view.
 */
const known = new Map<string, Promise<boolean | undefined>>();

function lookUpOldName(name: RepoNameParts): Promise<boolean | undefined> {
  const key = toRepoKey(name);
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
  const keys = useMemo(
    () => [...new Set(names.map((name) => toRepoKey(name)))].sort(),
    [names],
  );
  const wanted = keys.join("\n");
  const [answers, setAnswers] = useState<Record<string, boolean | undefined>>(
    {},
  );

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    for (const key of wanted.split("\n")) {
      const [username = "", repo = ""] = key.split("/");
      void lookUpOldName({ username, repo }).then((old) => {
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
