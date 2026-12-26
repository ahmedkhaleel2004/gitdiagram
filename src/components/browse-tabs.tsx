import { IntentLink } from "~/components/intent-link";
import { Play } from "lucide-react";
import { VIDEOS_ENABLED } from "~/lib/video-flag";
import styles from "./browse-catalog.module.css";

/** Switches between the diagram catalog and the explainer videos (and their reels). */
export function BrowseTabs({ active }: { active: "diagrams" | "videos" }) {
  if (!VIDEOS_ENABLED) return null;
  return (
    <nav aria-label="Browse" className={`e6-pocket ${styles.tabs}`}>
      <IntentLink
        href="/browse"
        aria-current={active === "diagrams" ? "page" : undefined}
        className={styles.tab}
      >
        Diagrams
      </IntentLink>
      <IntentLink
        href="/videos"
        aria-current={active === "videos" ? "page" : undefined}
        className={styles.tab}
      >
        Videos
      </IntentLink>
      <IntentLink href="/reels" className={styles.tab}>
        <Play
          className={styles.tabIcon}
          fill="currentColor"
          aria-hidden="true"
        />
        Reels
      </IntentLink>
    </nav>
  );
}
