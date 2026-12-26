import { readSiteData } from "~/lib/read-site-data";
import type { VideoPage } from "./catalog-types";

/** One page of the public gallery, also used by Reels and related videos. */
export function loadVideoPage(key: string, signal?: AbortSignal) {
  return readSiteData(
    key ? `/api/video/catalog?${key}` : "/api/video/catalog",
    async (response) => {
      if (!response.ok) throw new Error("The videos could not be loaded.");
      return (await response.json()) as VideoPage;
    },
    { credentials: "omit", signal },
  );
}
