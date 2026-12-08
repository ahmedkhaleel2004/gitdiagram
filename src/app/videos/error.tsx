"use client";

import { RotateCcw } from "lucide-react";
import styles from "~/components/browse-catalog.module.css";
import { BrowseTabs } from "~/components/browse-tabs";

/**
 * Shown when the gallery cannot be read and there is no earlier copy of the
 * page to show instead (a revalidation that fails keeps the last good one).
 */
export default function VideosError({ retry }: { retry: () => void }) {
  return (
    <main className={styles.stage}>
      <div className={`e6-slab ${styles.slab}`}>
        <div className={styles.inner}>
          <section className={styles.head}>
            <BrowseTabs active="videos" />
            <div className={styles.headCopy}>
              <h1 className={`e6-display ${styles.title}`}>
                Repos, explained in a minute
              </h1>
            </div>
          </section>
          <div role="alert" className={`e6-pocket ${styles.notice}`}>
            <h2 className={`e6-display ${styles.noticeTitle}`}>
              The videos could not be loaded
            </h2>
            <p className={styles.noticeText}>Try again in a moment.</p>
            <button
              type="button"
              onClick={() => retry()}
              className={`e6-key ${styles.noticeKey}`}
            >
              <RotateCcw size={15} aria-hidden="true" />
              Try again
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
